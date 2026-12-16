import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { createMediaServiceKit } from '../test-utils/media-service.fake';
import {
  acceptedAnalysisBody,
  fakeJpeg,
  rejectedAnalysisBody,
  unitEmbedding,
} from '../test-utils/face-fixtures';
import type { AuditService } from '../audit/audit.service';
import type { MailService } from '../mail/mail.service';
import { StorageService } from '../storage/storage.service';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
  parseFaceAnalysis,
} from '../workers/face-analysis';
import type { WorkerNotifierService } from '../workers/worker-notifier.service';
import {
  BIOMETRIC_CONSENT_TEXT,
  BIOMETRIC_CONSENT_TEXT_SHA256,
  BIOMETRIC_CONSENT_TEXT_VERSION,
} from './biometric-consent-version';
import type { PendingPhoto } from './biometric-purge';
import {
  MAX_ENROLLMENTS,
  REJECTION_BURST_THRESHOLD,
  type FacePose,
} from './biometrics.constants';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import { cosineSimilarity } from './face-similarity';
import {
  type BiometricsRepository,
  ConsentGoneError,
  type ConsentRecord,
  DifferentPersonError,
  FrontRequiredError,
  type EnrollmentRecord,
  EnrollmentLimitError,
  type NewEnrollment,
} from './biometrics.repository';
import { BiometricsService } from './biometrics.service';
import type { FaceDerivedService } from './face-derived.service';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const OTHER_ORG = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const USER = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const OTHER_USER = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const ADMIN = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const CURRENT = BIOMETRIC_CONSENT_TEXT_VERSION;

const actor = (overrides: Partial<TenantActor> = {}): TenantActor => ({
  userId: USER,
  organizationId: ORG,
  isSuperAdmin: false,
  permissionNames: new Set(['biometrics.manage-own']),
  ...overrides,
});

interface StoredEnrollment extends EnrollmentRecord {
  active: boolean;
  photoKey: string | null;
  embedding: Buffer | null;
}

function baseConsent(
  id: string,
  userId: string,
  organizationId: string,
): ConsentRecord {
  return {
    id,
    organizationId,
    userId,
    textVersion: CURRENT,
    textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
    adultDeclared: true,
    ageAtGrant: 30,
    grantedAt: new Date('2026-12-01T10:00:00Z'),
    revokedAt: null,
    revokedById: null,
    revokeReason: null,
  };
}

/** Repositorio en memoria que respeta las reglas del real (consentimiento vigente, una pose activa, tope). */
class FakeRepository {
  ages = new Map<string, number | null>([[USER, 30]]);
  consents: ConsentRecord[] = [];
  enrollments: StoredEnrollment[] = [];
  nextId = 1;
  /** Hace que `storeEnrollment` falle (consentimiento revocado en medio, tope, base caída...). */
  failStoreWith: Error | null = null;
  /** Rechazos contados por consentimiento (imita `recordRejection`). */
  rejections = new Map<string, number>();
  /** Evidencia con la que se otorgó cada consentimiento. */
  grants: Array<Record<string, unknown>> = [];

  readonly execute = jest.fn((sql: string, params: unknown[]) => {
    // Imita el SELECT de las claves de recortes que aún referencia alguna fila.
    if (sql.includes('SELECT "photoKey"')) {
      return Promise.resolve(
        this.enrollments
          .filter((e) => e.userId === params[0] && e.photoKey !== null)
          .map((e) => ({ photoKey: e.photoKey })),
      );
    }
    // Imita el UPDATE que deja `photoKey = NULL` de los recortes ya borrados.
    const [ids, keys] = params as [string[], string[]];
    ids.forEach((id, i) => {
      const row = this.enrollments.find((e) => e.id === id);
      if (row && row.photoKey === keys[i]) row.photoKey = null;
    });
    return Promise.resolve([]);
  });

  private id(prefix: string): string {
    return `${prefix}-${this.nextId++}`;
  }

  findUserAge(userId: string): Promise<number | null | undefined> {
    return Promise.resolve(this.ages.get(userId));
  }

  findActiveConsent(userId: string, organizationId: string) {
    return Promise.resolve(
      this.consents.find(
        (c) =>
          c.userId === userId &&
          c.organizationId === organizationId &&
          c.revokedAt === null,
      ) ?? null,
    );
  }

  listActiveEnrollments(userId: string, organizationId: string) {
    return Promise.resolve(
      this.enrollments.filter(
        (e) =>
          e.active &&
          e.userId === userId &&
          e.organizationId === organizationId,
      ),
    );
  }

  learned = {
    cameraConfirmed: { count: 0, lastAt: null as Date | null },
    derived: { count: 0, lastAt: null as Date | null },
  };

  summarizeLearnedVectors() {
    return Promise.resolve(this.learned);
  }

  grantConsent(input: {
    userId: string;
    organizationId: string;
    textVersion: string;
    textSha256: string;
    adultDeclared: boolean;
    ageAtGrant: number | null;
    ip: string | null;
    userAgent: string | null;
  }) {
    this.grants.push({ ...input });
    const existing = this.consents.find(
      (c) =>
        c.userId === input.userId &&
        c.organizationId === input.organizationId &&
        c.revokedAt === null,
    );
    if (existing && existing.textVersion === input.textVersion) {
      return Promise.resolve({ consent: existing, changed: false });
    }
    if (existing) {
      existing.revokedAt = new Date();
      existing.revokeReason = 'text_changed';
    }
    const consent: ConsentRecord = {
      ...baseConsent(this.id('consent'), input.userId, input.organizationId),
      textVersion: input.textVersion,
      textSha256: input.textSha256,
      adultDeclared: input.adultDeclared,
      ageAtGrant: input.ageAtGrant,
      grantedAt: new Date('2026-12-10T12:00:00Z'),
    };
    this.consents.push(consent);
    if (existing) {
      this.enrollments
        .filter((e) => e.consentId === existing.id && e.active)
        .forEach((e) => (e.consentId = consent.id));
    }
    return Promise.resolve({ consent, changed: true });
  }

  revokeAndPurge(
    userIds: readonly string[],
    reason: ConsentRecord['revokeReason'],
    revokedById: string | null,
    organizationId: string | null = null,
  ) {
    const photos: PendingPhoto[] = [];
    let purged = 0;
    const inScope = (org: string) =>
      organizationId === null || org === organizationId;
    for (const e of this.enrollments) {
      if (userIds.includes(e.userId) && e.active && inScope(e.organizationId)) {
        e.active = false;
        purged++;
        if (e.photoKey) photos.push({ id: e.id, photoKey: e.photoKey });
      }
    }
    const consentIds: string[] = [];
    for (const c of this.consents) {
      if (
        userIds.includes(c.userId) &&
        c.revokedAt === null &&
        inScope(c.organizationId)
      ) {
        c.revokedAt = new Date('2026-12-10T13:00:00Z');
        c.revokedById = revokedById;
        c.revokeReason = reason;
        consentIds.push(c.id);
      }
    }
    return Promise.resolve({
      consentIds,
      enrollmentsPurged: purged,
      photos,
      userIds: [...userIds],
    });
  }

  recordRejection(userId: string, organizationId: string) {
    const consent = this.consents.find(
      (c) =>
        c.userId === userId &&
        c.organizationId === organizationId &&
        c.revokedAt === null,
    );
    if (!consent) return Promise.resolve(null);
    const rejectedCount = (this.rejections.get(consent.id) ?? 0) + 1;
    this.rejections.set(consent.id, rejectedCount);
    return Promise.resolve({ consentId: consent.id, rejectedCount });
  }

  storeEnrollment(input: NewEnrollment) {
    if (this.failStoreWith) {
      return Promise.reject(this.failStoreWith);
    }
    const consent = this.consents.find(
      (c) =>
        c.userId === input.userId &&
        c.organizationId === input.organizationId &&
        c.revokedAt === null,
    );
    if (!consent || consent.textVersion !== input.currentTextVersion) {
      return Promise.reject(new ConsentGoneError());
    }
    // Misma regla que el repositorio real: front obligatoria y mismo rostro.
    const activeNow = this.enrollments.filter(
      (e) =>
        e.userId === input.userId &&
        e.organizationId === input.organizationId &&
        e.active,
    );
    if (input.pose !== 'front' && !activeNow.some((e) => e.pose === 'front')) {
      return Promise.reject(new FrontRequiredError());
    }
    const references =
      input.pose === 'front'
        ? activeNow.filter((e) => e.pose !== 'front')
        : activeNow.filter((e) => e.pose === 'front');
    for (const ref of references) {
      if (
        ref.embedding &&
        cosineSimilarity(input.embedding, ref.embedding) < input.minSimilarity
      ) {
        return Promise.reject(new DifferentPersonError());
      }
    }
    const replaced: PendingPhoto[] = [];
    for (const e of this.enrollments) {
      if (
        e.userId === input.userId &&
        e.organizationId === input.organizationId &&
        e.pose === input.pose &&
        e.active
      ) {
        e.active = false;
        if (e.photoKey) replaced.push({ id: e.id, photoKey: e.photoKey });
      }
    }
    if (
      this.enrollments.filter((e) => e.userId === input.userId && e.active)
        .length >= MAX_ENROLLMENTS
    ) {
      return Promise.reject(new EnrollmentLimitError());
    }
    const row: StoredEnrollment = {
      id: this.id('enrollment'),
      organizationId: input.organizationId,
      userId: input.userId,
      consentId: consent.id,
      pose: input.pose,
      model: input.model,
      quality: input.quality,
      source: input.source,
      createdAt: new Date('2026-12-10T12:30:00Z'),
      active: true,
      photoKey: input.photoKey,
      embedding: input.embedding,
    };
    this.enrollments.push(row);
    return Promise.resolve({ enrollment: row, replaced });
  }

  deleteEnrollment(id: string, userId: string, organizationId: string) {
    const row = this.enrollments.find(
      (e) =>
        e.id === id &&
        e.userId === userId &&
        e.organizationId === organizationId &&
        e.active,
    );
    if (!row) return Promise.resolve(null);
    row.active = false;
    return Promise.resolve({
      enrollment: row,
      photos: row.photoKey ? [{ id: row.id, photoKey: row.photoKey }] : [],
    });
  }

  findOwnPhotoKey(id: string, userId: string, organizationId: string) {
    const row = this.enrollments.find(
      (e) =>
        e.id === id &&
        e.userId === userId &&
        e.organizationId === organizationId &&
        e.active,
    );
    return Promise.resolve(row?.photoKey ?? null);
  }

  findLatestConsent(userId: string, organizationId: string | null) {
    const found = [...this.consents]
      .reverse()
      .find(
        (c) =>
          c.userId === userId &&
          (organizationId === null || c.organizationId === organizationId),
      );
    return Promise.resolve(found ?? null);
  }

  listConsentedUsers = jest.fn(
    (
      organizationId: string | null,
      _version: string,
      limit: number,
      offset: number,
      userId?: string,
    ) => {
      const rows = this.consents
        .filter(
          (c) =>
            c.revokedAt === null &&
            (organizationId === null || c.organizationId === organizationId) &&
            (userId === undefined || c.userId === userId),
        )
        .map((c) => ({
          userId: c.userId,
          name: `Persona ${c.userId.slice(0, 4)}`,
          consentId: c.id,
          organization: {
            id: c.organizationId,
            name: `Condominio ${c.organizationId.slice(0, 4)}`,
          },
          unit: { id: 'unit-1', identifier: 'A-101' },
          family: { id: 'fam-1', name: 'Familia Pérez' },
          consentGrantedAt: c.grantedAt,
          activePoses: this.enrollments.filter(
            (e) => e.userId === c.userId && e.active,
          ).length,
          enrolled: false,
        }));
      return Promise.resolve({
        total: rows.length,
        items: rows.slice(offset, offset + limit),
      });
    },
  );
}

function build(
  env: Record<string, string | undefined> = { FACE_ENROLLMENT_ENABLED: 'true' },
) {
  const repository = new FakeRepository();
  const kit = createMediaServiceKit();
  const analyzeFace = jest.fn();
  const config = {
    get: (name: string) => env[name],
  } as unknown as ConfigService;
  const auditLog = jest.fn().mockResolvedValue(undefined);
  const limiter = new FaceAnalysisLimiter(config);
  const mail = {
    faceConsentGranted: jest.fn().mockResolvedValue(undefined),
    faceConsentRevoked: jest.fn().mockResolvedValue(undefined),
  };
  const derived = {
    isEnabled: jest.fn().mockReturnValue(false),
    regenerateForOrganization: jest.fn(),
  };
  const service = new BiometricsService(
    repository as unknown as BiometricsRepository,
    config,
    { analyzeFace } as unknown as WorkerNotifierService,
    new StorageService(kit.driver),
    kit.media,
    limiter,
    { log: auditLog } as unknown as AuditService,
    mail as unknown as MailService,
    derived as unknown as FaceDerivedService,
  );
  return {
    service,
    repository,
    kit,
    analyzeFace,
    auditLog,
    limiter,
    mail,
    derived,
  };
}

async function consent(service: BiometricsService, who = actor()) {
  return service.grantConsent(who, {
    textVersion: CURRENT,
    adultDeclared: true,
  });
}

const file = (size = 1500) => ({ buffer: fakeJpeg(size), size });
const accepted = () => parseFaceAnalysis(acceptedAnalysisBody());

describe('BiometricsService', () => {
  describe('estado', () => {
    it('sin nada registrado: habilitado, elegible, sin consentimiento y no enrolado', async () => {
      const { service } = build();

      await expect(service.getState(actor())).resolves.toEqual({
        enabled: true,
        eligible: true,
        ineligibleReason: null,
        adultDeclarationRequired: true,
        consentTextVersion: CURRENT,
        consentText: BIOMETRIC_CONSENT_TEXT,
        consent: null,
        enrollments: [],
        poses: ['front', 'left', 'right', 'down', 'up'],
        requiredPoses: ['front'],
        minPoses: 3,
        maxEnrollments: 8,
        enrolled: false,
        learnedVectors: {
          cameraConfirmed: { count: 0, lastAt: null },
          derived: { count: 0, lastAt: null },
        },
      });
    });

    it('learnedVectors: la persona ve cuántos vectores de cámara y derivados tiene y la fecha del último (sin ids ni imágenes)', async () => {
      const { service, repository } = build();
      const last = new Date('2026-12-01T10:00:00Z');
      repository.learned = {
        cameraConfirmed: { count: 3, lastAt: last },
        derived: { count: 12, lastAt: null },
      };

      const state = await service.getState(actor());

      expect(state.learnedVectors).toEqual({
        cameraConfirmed: { count: 3, lastAt: last },
        derived: { count: 12, lastAt: null },
      });
      expect(JSON.stringify(state)).not.toMatch(/photoKey|embedding/i);
    });

    it('con el interruptor apagado (o sin definir) responde enabled:false y sigue siendo legible', async () => {
      for (const env of [{ FACE_ENROLLMENT_ENABLED: 'false' }, {}]) {
        const { service } = build(env);
        await expect(service.getState(actor())).resolves.toMatchObject({
          enabled: false,
        });
      }
    });

    it('una cuenta menor de 18 no es elegible (underage)', async () => {
      const { service, repository } = build();
      repository.ages.set(USER, 17);

      await expect(service.getState(actor())).resolves.toMatchObject({
        eligible: false,
        ineligibleReason: 'underage',
        adultDeclarationRequired: false,
      });
    });

    it('18 años exactos es elegible; la declaración de mayoría se exige siempre mientras sea elegible', async () => {
      const { service, repository } = build();
      for (const age of [18, 45, null]) {
        repository.ages.set(USER, age);
        await expect(service.getState(actor())).resolves.toMatchObject({
          eligible: true,
          adultDeclarationRequired: true,
        });
      }
    });

    it('enrolled exige consentimiento ACTUAL + pose front + al menos 3 poses', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      // 1 pose: no.
      await expect(service.getState(actor())).resolves.toMatchObject({
        enrolled: false,
      });
      await service.enroll(actor(), file(), 'left');
      // 2 poses: no.
      await expect(service.getState(actor())).resolves.toMatchObject({
        enrolled: false,
      });
      await service.enroll(actor(), file(), 'up');
      await service.enroll(actor(), file(), 'right');
      const state = await service.getState(actor());
      expect(state.enrolled).toBe(true);
      expect(state.enrollments).toHaveLength(4);
      // El texto cambió: deja de estar enrolado hasta aceptar de nuevo (no se purga nada).
      repository.consents[0].textVersion = '0.9';
      const outdated = await service.getState(actor());
      expect(outdated.enrolled).toBe(false);
      expect(outdated.consent).toMatchObject({
        textVersion: '0.9',
        current: false,
      });
      expect(outdated.enrollments).toHaveLength(4);
    });

    it('no revela vectores ni claves de objeto', async () => {
      const { service, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');

      const serialized = JSON.stringify(await service.getState(actor()));
      for (const forbidden of ['embedding', 'photoKey', 'users/', '.jpg']) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    it('una sesión sin condominio (super-admin) recibe 403', async () => {
      const { service } = build();
      await expect(
        service.getState(actor({ organizationId: null, isSuperAdmin: true })),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('consentimiento', () => {
    it('lo da con la versión vigente y queda reflejado en el estado', async () => {
      const { service } = build();

      const result = await consent(service);

      expect(result.changed).toBe(true);
      expect(result.state.consent).toEqual({
        grantedAt: new Date('2026-12-10T12:00:00Z'),
        textVersion: CURRENT,
        current: true,
      });
    });

    it('400 si textVersion no es la vigente', async () => {
      const { service } = build();
      await expect(
        service.grantConsent(actor(), { textVersion: '0.1' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('403 si la cuenta es menor de 18', async () => {
      const { service, repository } = build();
      repository.ages.set(USER, 17);
      await expect(consent(service)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('exige adultDeclared: true SIEMPRE (sin edad, con edad >= 18): sin él, 400', async () => {
      const { service, repository } = build();
      for (const age of [null, 30]) {
        repository.ages.set(USER, age);
        await expect(
          service.grantConsent(actor(), { textVersion: CURRENT }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          service.grantConsent(actor(), {
            textVersion: CURRENT,
            adultDeclared: false,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(repository.consents).toHaveLength(0);
    });

    it('guarda adultDeclared, la edad al otorgar, el hash del texto y la evidencia (IP y user-agent)', async () => {
      const { service, repository } = build();
      repository.ages.set(USER, 41);

      await service.grantConsent(
        actor(),
        { textVersion: CURRENT, adultDeclared: true },
        { ip: '203.0.113.7', userAgent: 'UA/1.0' },
      );

      expect(repository.grants[0]).toMatchObject({
        adultDeclared: true,
        ageAtGrant: 41,
        textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
        ip: '203.0.113.7',
        userAgent: 'UA/1.0',
      });
    });

    it('sin edad registrada guarda ageAtGrant null', async () => {
      const { service, repository } = build();
      repository.ages.set(USER, null);
      await consent(service);
      expect(repository.grants[0]).toMatchObject({ ageAtGrant: null });
    });

    it('es idempotente: con uno vigente de esa versión no crea otro y no cambia nada', async () => {
      const { service, repository } = build();
      await consent(service);

      const again = await consent(service);

      expect(again.changed).toBe(false);
      expect(repository.consents).toHaveLength(1);
    });

    it('con el interruptor apagado: 503 FACE_UNAVAILABLE', async () => {
      const { service } = build({ FACE_ENROLLMENT_ENABLED: 'false' });
      const error = await consent(service).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({
        code: 'FACE_UNAVAILABLE',
      });
    });

    it('aceptar una versión nueva reemplaza el consentimiento (text_changed) y conserva las poses', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      repository.consents[0].textVersion = '0.9';

      const result = await consent(service);

      expect(result.changed).toBe(true);
      expect(repository.consents.map((c) => c.revokeReason)).toEqual([
        'text_changed',
        null,
      ]);
      expect(result.state.consent?.current).toBe(true);
      expect(result.state.enrollments).toHaveLength(1);
    });
  });

  describe('revocar el consentimiento', () => {
    it('purga TODAS las poses, borra los recortes de R2 y deja la fila sin clave', async () => {
      const { service, repository, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      await service.enroll(actor(), file(), 'left');
      expect(kit.driver.objects.size).toBe(2);

      const result = await service.revokeOwnConsent(actor());

      expect(result.changed).toBe(true);
      expect(result.purgedEnrollments).toBe(2);
      expect(result.state.consent).toBeNull();
      expect(result.state.enrollments).toEqual([]);
      expect(result.state.enrolled).toBe(false);
      expect(kit.driver.objects.size).toBe(0);
      expect(repository.enrollments.every((e) => e.photoKey === null)).toBe(
        true,
      );
      expect(repository.consents[0]).toMatchObject({
        revokeReason: 'self',
        revokedById: null,
      });
    });

    it('funciona aunque el interruptor esté apagado', async () => {
      const { service, repository } = build({
        FACE_ENROLLMENT_ENABLED: 'false',
      });
      repository.consents.push(baseConsent('c1', USER, ORG));

      const result = await service.revokeOwnConsent(actor());

      expect(result.changed).toBe(true);
      expect(repository.consents[0].revokedAt).not.toBeNull();
    });

    it('es idempotente: sin nada que revocar responde el estado y changed:false', async () => {
      const { service } = build();
      const result = await service.revokeOwnConsent(actor());
      expect(result.changed).toBe(false);
      expect(result.consent).toBeNull();
      expect(result.state.consent).toBeNull();
    });

    it('si R2 falla al borrar, la revocación igual vale y el recorte queda pendiente para el barrido', async () => {
      const { service, repository, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      const [key] = [...kit.driver.objects.keys()];
      kit.driver.failDeleteOf.add(key);

      const result = await service.revokeOwnConsent(actor());

      expect(result.state.consent).toBeNull();
      expect(kit.driver.objects.has(key)).toBe(true);
      // La fila NO queda marcada como purgada del todo: conserva la clave.
      expect(repository.enrollments[0].photoKey).toBe(key);
    });
  });

  describe('registrar una pose', () => {
    async function ready() {
      const kit = build();
      kit.analyzeFace.mockResolvedValue(accepted());
      await consent(kit.service);
      return kit;
    }

    it('guarda el vector y SOLO el recorte (en users/{id}/face/); la foto original nunca se persiste', async () => {
      const { service, repository, kit, analyzeFace } = await ready();
      const upload = file(5000);

      const outcome = await service.enroll(actor(), upload, 'front');

      expect(outcome.kind).toBe('enrolled');
      expect(analyzeFace).toHaveBeenCalledWith(upload.buffer, 'front');
      expect(kit.driver.objects.size).toBe(1);
      const [[key, object]] = [...kit.driver.objects.entries()];
      expect(key).toMatch(
        new RegExp(`^users/${USER}/face/[0-9a-f-]{36}\\.jpg$`),
      );
      expect(object.body.length).toBeLessThan(upload.buffer.length);
      expect(object.body.equals(upload.buffer)).toBe(false);
      expect(repository.enrollments[0]).toMatchObject({
        pose: 'front',
        model: 'face-model-test',
        quality: 0.91,
        source: 'selfie',
      });
    });

    it('subir de nuevo una pose reemplaza la anterior y borra su recorte', async () => {
      const { service, repository, kit } = await ready();
      await service.enroll(actor(), file(), 'front');
      const [oldKey] = [...kit.driver.objects.keys()];

      const outcome = await service.enroll(actor(), file(), 'front');

      expect(outcome.kind).toBe('enrolled');
      expect(
        repository.enrollments.filter((e) => e.active && e.pose === 'front'),
      ).toHaveLength(1);
      expect(kit.driver.objects.has(oldKey)).toBe(false);
      expect(kit.driver.objects.size).toBe(1);
    });

    it('un rechazo del análisis devuelve el motivo y NO guarda nada', async () => {
      const { service, repository, kit, analyzeFace } = await ready();
      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(rejectedAnalysisBody('wrong_pose')),
      );

      const outcome = await service.enroll(actor(), file(), 'front');

      expect(outcome).toEqual({
        kind: 'rejected',
        reason: 'wrong_pose',
        detectedPose: 'left',
        yaw: 40,
        pitch: 0,
      });
      expect(kit.driver.objects.size).toBe(0);
      expect(repository.enrollments).toHaveLength(0);
    });

    describe('registro de calibración [FACE-POSE]', () => {
      const poseLines = (log: jest.SpyInstance): string[] =>
        (log.mock.calls as unknown[][])
          .map((call) => String(call[0]))
          .filter((line) => line.startsWith('[FACE-POSE]'));

      afterEach(() => jest.restoreAllMocks());

      it('un rechazo deja UNA línea con lo que midió el servidor y lo del navegador, sin identificadores', async () => {
        const { service, analyzeFace } = await ready();
        const log = jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined);
        analyzeFace.mockResolvedValue(
          parseFaceAnalysis(rejectedAnalysisBody('wrong_pose')),
        );

        await service.enroll(actor(), file(), 'front', {
          yaw: '0.0412',
          pitch: '-0.1000',
        });

        expect(poseLines(log)).toEqual([
          '[FACE-POSE] expected=front result=wrong_pose detected=left yaw=40.0000 pitch=0.0000 clientYaw=0.0412 clientPitch=-0.1000',
        ]);
        const line = poseLines(log)[0];
        expect(line).not.toContain(USER);
        expect(line).not.toContain(ORG);
      });

      it('una pose aceptada deja una línea con result=accepted y "-" si el navegador no informó', async () => {
        const { service, analyzeFace } = await ready();
        const log = jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined);
        analyzeFace.mockResolvedValue(accepted());

        await service.enroll(actor(), file(), 'front');

        const lines = poseLines(log);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(
          /^\[FACE-POSE\] expected=front result=accepted detected=\w+ yaw=-?\d+\.\d{4} pitch=-?\d+\.\d{4} clientYaw=- clientPitch=-$/,
        );
      });

      it('sin medición (rostro no detectado) escribe detected=null y yaw/pitch "-"', async () => {
        const { service, analyzeFace } = await ready();
        const log = jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined);
        analyzeFace.mockResolvedValue(
          parseFaceAnalysis(
            rejectedAnalysisBody('no_face', {
              detected_pose: null,
              yaw: null,
              pitch: null,
            }),
          ),
        );

        await service.enroll(actor(), file(), 'front');

        expect(poseLines(log)).toEqual([
          '[FACE-POSE] expected=front result=no_face detected=null yaw=- pitch=- clientYaw=- clientPitch=-',
        ]);
      });
    });

    it('el rechazo redondea yaw/pitch a 4 decimales y conserva null', async () => {
      const { service, analyzeFace } = await ready();
      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(
          rejectedAnalysisBody('wrong_pose', {
            yaw: 0.123456,
            pitch: -0.98767,
          }),
        ),
      );
      await expect(service.enroll(actor(), file(), 'front')).resolves.toEqual(
        expect.objectContaining({ yaw: 0.1235, pitch: -0.9877 }),
      );

      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(
          rejectedAnalysisBody('no_face', {
            yaw: null,
            pitch: null,
            detected_pose: null,
          }),
        ),
      );
      await expect(service.enroll(actor(), file(), 'front')).resolves.toEqual(
        expect.objectContaining({ yaw: null, pitch: null }),
      );
    });

    it('sin consentimiento vigente: 409 CONSENT_REQUIRED, sin llamar al análisis', async () => {
      const { service, analyzeFace } = build();
      const error = await service
        .enroll(actor(), file(), 'front')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'CONSENT_REQUIRED',
      });
      expect(analyzeFace).not.toHaveBeenCalled();
    });

    it('con el consentimiento de un texto anterior: 409 CONSENT_REQUIRED', async () => {
      const { service, repository, analyzeFace } = await ready();
      repository.consents[0].textVersion = '0.9';

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
      expect(analyzeFace).not.toHaveBeenCalled();
    });

    it('una cuenta menor de 18: 403', async () => {
      const { service, repository } = await ready();
      repository.ages.set(USER, 16);
      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('interruptor apagado: 503 FACE_UNAVAILABLE', async () => {
      const { service, analyzeFace } = build({});
      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'FACE_UNAVAILABLE' } });
      expect(analyzeFace).not.toHaveBeenCalled();
    });

    it.each([
      ['sin archivo', undefined],
      ['archivo vacío', { buffer: Buffer.alloc(0), size: 0 }],
      [
        'de más de 2 MB',
        { buffer: fakeJpeg(2 * 1024 * 1024 + 1), size: 2 * 1024 * 1024 + 1 },
      ],
      [
        'que no es JPEG (PNG)',
        { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]), size: 8 },
      ],
      [
        'que no es JPEG (HTML)',
        { buffer: Buffer.from('<html>hola</html>'), size: 17 },
      ],
    ])('400 con un archivo %s', async (_name, upload) => {
      const { service, analyzeFace } = await ready();
      await expect(
        service.enroll(actor(), upload, 'front'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(analyzeFace).not.toHaveBeenCalled();
    });

    it('acepta un archivo de exactamente 2 MB', async () => {
      const { service } = await ready();
      const size = 2 * 1024 * 1024;
      await expect(
        service.enroll(actor(), { buffer: fakeJpeg(size), size }, 'front'),
      ).resolves.toMatchObject({ kind: 'enrolled' });
    });

    it('400 con una pose inválida', async () => {
      const { service } = await ready();
      await expect(
        service.enroll(actor(), file(), 'back' as FacePose),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('manager no disponible: 503 FACE_UNAVAILABLE y no queda nada', async () => {
      const { service, repository, kit, analyzeFace } = await ready();
      analyzeFace.mockRejectedValue(new FaceAnalysisUnavailableError());

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'FACE_UNAVAILABLE' } });
      expect(kit.driver.objects.size).toBe(0);
      expect(repository.enrollments).toHaveLength(0);
    });

    it('el manager rechaza la imagen (400/413): 400 al cliente', async () => {
      const { service, analyzeFace } = await ready();
      for (const status of [400, 413] as const) {
        analyzeFace.mockRejectedValue(new FaceAnalysisImageError(status));
        await expect(
          service.enroll(actor(), file(), 'front'),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('respuesta mal formada del manager: 503 FACE_UNAVAILABLE', async () => {
      const { service, analyzeFace } = await ready();
      analyzeFace.mockRejectedValue(
        new FaceAnalysisInvalidResponseError(
          'Respuesta de /face/analyze inválida: embedding_b64 debe medir 2048 bytes',
        ),
      );

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'FACE_UNAVAILABLE' } });
    });

    it('un error inesperado del análisis se propaga (no se disfraza)', async () => {
      const { service, analyzeFace } = await ready();
      analyzeFace.mockRejectedValue(new TypeError('bug'));
      await expect(service.enroll(actor(), file(), 'front')).rejects.toThrow(
        TypeError,
      );
    });

    it('R2 caído al guardar el recorte: 503 y no se registra la pose', async () => {
      const { service, repository, kit } = await ready();
      kit.driver.failing = true;

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'FACE_UNAVAILABLE' } });
      expect(repository.enrollments).toHaveLength(0);
    });

    it('se revoca el consentimiento mientras se sube: 409 y el recorte ya subido se borra', async () => {
      const { service, repository, kit } = await ready();
      repository.failStoreWith = new ConsentGoneError();

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
      expect(kit.driver.objects.size).toBe(0);
    });

    it('tope de poses: 409 ENROLLMENT_LIMIT y el recorte subido se borra', async () => {
      const { service, repository, kit } = await ready();
      repository.failStoreWith = new EnrollmentLimitError();

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'ENROLLMENT_LIMIT' } });
      expect(kit.driver.objects.size).toBe(0);
    });

    it('un error de base de datos se propaga y no deja el recorte huérfano', async () => {
      const { service, repository, kit } = await ready();
      repository.failStoreWith = new Error('db caída');

      await expect(service.enroll(actor(), file(), 'front')).rejects.toThrow(
        'db caída',
      );
      expect(kit.driver.objects.size).toBe(0);
    });

    it('unique violation (dos subidas simultáneas de la misma pose): 409 ENROLLMENT_CONFLICT', async () => {
      const { service, repository } = await ready();
      repository.failStoreWith = Object.assign(new Error('dup'), {
        code: '23505',
      });

      await expect(
        service.enroll(actor(), file(), 'front'),
      ).rejects.toMatchObject({ response: { code: 'ENROLLMENT_CONFLICT' } });
    });
  });

  describe('el rostro debe ser de una sola persona', () => {
    async function ready() {
      const kit = build();
      kit.analyzeFace.mockResolvedValue(accepted());
      await consent(kit.service);
      return kit;
    }
    const otherFace = () =>
      parseFaceAnalysis(
        acceptedAnalysisBody({
          embedding_b64: unitEmbedding(1.1).toString('base64'),
        }),
      );

    it('otra pose sin una front activa: 409 FRONT_REQUIRED y NO se llama al manager', async () => {
      const { service, analyzeFace, kit } = await ready();
      const error = await service
        .enroll(actor(), file(), 'left')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'FRONT_REQUIRED',
      });
      expect(analyzeFace).not.toHaveBeenCalled();
      expect(kit.driver.objects.size).toBe(0);
    });

    it('si la front desaparece entre el chequeo y el guardado: 409 FRONT_REQUIRED y el recorte se borra', async () => {
      const { service, repository, kit } = await ready();
      await service.enroll(actor(), file(), 'front');
      repository.failStoreWith = new FrontRequiredError();
      await expect(
        service.enroll(actor(), file(), 'left'),
      ).rejects.toMatchObject({ response: { code: 'FRONT_REQUIRED' } });
      expect(kit.driver.objects.size).toBe(1);
    });

    it('una pose de OTRA persona (vector distinto al de front): 422 different_person, no guarda nada y borra el recorte', async () => {
      const { service, repository, kit, analyzeFace } = await ready();
      await service.enroll(actor(), file(), 'front');
      analyzeFace.mockResolvedValue(otherFace());

      const outcome = await service.enroll(actor(), file(), 'left');

      expect(outcome).toEqual({
        kind: 'rejected',
        reason: 'different_person',
        detectedPose: 'front',
        yaw: 1.5,
        pitch: -2,
      });
      expect(repository.enrollments.filter((e) => e.active)).toHaveLength(1);
      expect(kit.driver.objects.size).toBe(1);
    });

    it('la misma persona (vector parecido) se acepta', async () => {
      const { service, analyzeFace } = await ready();
      await service.enroll(actor(), file(), 'front');
      // Un vector muy cercano (misma semilla con un desfase mínimo).
      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(
          acceptedAnalysisBody({
            embedding_b64: unitEmbedding(1.001).toString('base64'),
          }),
        ),
      );
      await expect(
        service.enroll(actor(), file(), 'left'),
      ).resolves.toMatchObject({ kind: 'enrolled' });
    });

    it('reemplazar front habiendo otras poses: si la nueva no coincide con alguna, 422 different_person y se conserva todo', async () => {
      const { service, repository, kit, analyzeFace } = await ready();
      await service.enroll(actor(), file(), 'front');
      await service.enroll(actor(), file(), 'left');
      analyzeFace.mockResolvedValue(otherFace());

      const outcome = await service.enroll(actor(), file(), 'front');

      expect(outcome).toMatchObject({
        kind: 'rejected',
        reason: 'different_person',
      });
      expect(repository.enrollments.filter((e) => e.active)).toHaveLength(2);
      expect(kit.driver.objects.size).toBe(2);
    });

    it('reemplazar front SIN otras poses siempre se acepta (no hay con qué comparar)', async () => {
      const { service, analyzeFace } = await ready();
      await service.enroll(actor(), file(), 'front');
      analyzeFace.mockResolvedValue(otherFace());
      await expect(
        service.enroll(actor(), file(), 'front'),
      ).resolves.toMatchObject({ kind: 'enrolled' });
    });
  });

  describe('rechazos con rastro', () => {
    it('cuenta cada rechazo y, al llegar al umbral, deja UNA entrada de auditoría (sin datos de la imagen)', async () => {
      const { service, auditLog, analyzeFace } = build();
      await consent(service);
      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(rejectedAnalysisBody('blurry')),
      );

      for (let i = 0; i < REJECTION_BURST_THRESHOLD - 1; i++) {
        await service.enroll(actor(), file(), 'front');
      }
      expect(auditLog).not.toHaveBeenCalled();
      await service.enroll(actor(), file(), 'front');
      expect(auditLog).toHaveBeenCalledTimes(1);
      // Pasado el umbral no se repite en la misma ventana.
      await service.enroll(actor(), file(), 'front');
      await service.enroll(actor(), file(), 'front');
      expect(auditLog).toHaveBeenCalledTimes(1);

      const [entry] = auditLog.mock.calls[0] as [Record<string, unknown>];
      expect(entry).toMatchObject({
        module: 'BIOMETRICS',
        action: 'FACE_ENROLL_REJECTED_BURST',
        userId: USER,
        organizationId: ORG,
        entityType: 'BiometricConsent',
        newValue: { rejectedCount: REJECTION_BURST_THRESHOLD, windowHours: 24 },
      });
      expect(JSON.stringify(entry)).not.toMatch(
        /embedding|photoKey|image|base64/i,
      );
    });

    it('un rechazo por different_person también cuenta', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(
          acceptedAnalysisBody({
            embedding_b64: unitEmbedding(1.1).toString('base64'),
          }),
        ),
      );
      await service.enroll(actor(), file(), 'left');
      expect([...repository.rejections.values()]).toEqual([1]);
    });

    it('si el contador o la auditoría fallan, el rechazo igual se responde', async () => {
      const { service, repository, auditLog, analyzeFace } = build();
      await consent(service);
      analyzeFace.mockResolvedValue(
        parseFaceAnalysis(rejectedAnalysisBody('blurry')),
      );
      jest
        .spyOn(repository, 'recordRejection')
        .mockRejectedValue(new Error('db'));
      await expect(
        service.enroll(actor(), file(), 'front'),
      ).resolves.toMatchObject({ kind: 'rejected', reason: 'blurry' });
      expect(auditLog).not.toHaveBeenCalled();
    });

    it('un éxito no cuenta como rechazo', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      expect(repository.rejections.size).toBe(0);
    });
  });

  describe('concurrencia hacia el manager', () => {
    async function ready(env?: Record<string, string>) {
      const kit = build({ FACE_ENROLLMENT_ENABLED: 'true', ...env });
      await consent(kit.service);
      return kit;
    }

    it('un solo análisis en curso por persona: el segundo es 429 FACE_IN_PROGRESS sin llamar al manager', async () => {
      const { service, analyzeFace } = await ready();
      let finish: (value: ReturnType<typeof accepted>) => void = () =>
        undefined;
      analyzeFace.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const first = service.enroll(actor(), file(), 'front');
      await new Promise((resolve) => setImmediate(resolve));

      const second = await service
        .enroll(actor(), file(), 'front')
        .catch((e: unknown) => e);

      expect((second as { getStatus(): number }).getStatus()).toBe(429);
      expect(
        (second as { getResponse(): unknown }).getResponse(),
      ).toMatchObject({
        code: 'FACE_IN_PROGRESS',
      });
      expect(analyzeFace).toHaveBeenCalledTimes(1);
      finish(accepted());
      await expect(first).resolves.toMatchObject({ kind: 'enrolled' });
      // El cupo se liberó: la persona puede volver a subir.
      analyzeFace.mockResolvedValue(accepted());
      await expect(
        service.enroll(actor(), file(), 'front'),
      ).resolves.toMatchObject({ kind: 'enrolled' });
    });

    it('tope global: con FACE_ANALYSIS_MAX_CONCURRENT=1 otra persona recibe 429 FACE_BUSY y no llama al manager', async () => {
      const { service, repository, analyzeFace } = await ready({
        FACE_ANALYSIS_MAX_CONCURRENT: '1',
      });
      repository.ages.set(OTHER_USER, 40);
      await consent(service, actor({ userId: OTHER_USER }));
      let finish: (value: ReturnType<typeof accepted>) => void = () =>
        undefined;
      analyzeFace.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const first = service.enroll(actor(), file(), 'front');
      await new Promise((resolve) => setImmediate(resolve));

      const second = await service
        .enroll(actor({ userId: OTHER_USER }), file(), 'front')
        .catch((e: unknown) => e);

      expect((second as { getStatus(): number }).getStatus()).toBe(429);
      expect(
        (second as { getResponse(): unknown }).getResponse(),
      ).toMatchObject({
        code: 'FACE_BUSY',
      });
      expect(analyzeFace).toHaveBeenCalledTimes(1);
      finish(accepted());
      await first;
    });

    it('el manager responde 429/busy: 429 FACE_BUSY reintentable (no 503)', async () => {
      const { service, analyzeFace } = await ready();
      analyzeFace.mockRejectedValue(new FaceAnalysisBusyError());
      const error = await service
        .enroll(actor(), file(), 'front')
        .catch((e: unknown) => e);
      expect((error as { getStatus(): number }).getStatus()).toBe(429);
      expect((error as { getResponse(): unknown }).getResponse()).toMatchObject(
        {
          code: 'FACE_BUSY',
          retryAfterSeconds: expect.any(Number) as number,
        },
      );
    });

    it('los cupos se liberan SIEMPRE (manager caído, rechazo, éxito): nada queda tomado', async () => {
      const { service, analyzeFace, limiter } = await ready();
      analyzeFace.mockRejectedValueOnce(new FaceAnalysisUnavailableError());
      await service.enroll(actor(), file(), 'front').catch(() => undefined);
      analyzeFace.mockRejectedValueOnce(new TypeError('bug'));
      await service.enroll(actor(), file(), 'front').catch(() => undefined);
      analyzeFace.mockResolvedValueOnce(
        parseFaceAnalysis(rejectedAnalysisBody('blurry')),
      );
      await service.enroll(actor(), file(), 'front');
      analyzeFace.mockResolvedValueOnce(accepted());
      await service.enroll(actor(), file(), 'front');

      // Si algún cupo hubiera quedado tomado, esto lanzaría 429.
      for (let i = 0; i < limiter.maxConcurrent; i++) {
        expect(() => limiter.acquireGlobal()).not.toThrow();
      }
      expect(() => limiter.acquireUser(USER)).not.toThrow();
    });
  });

  describe('recortes huérfanos en R2', () => {
    it('al revocar se borra TODO el prefijo users/{id}/face/, también el objeto sin fila', async () => {
      const { service, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      // Un objeto que nunca llegó a tener fila (el proceso murió entre put e INSERT).
      const orphan = `users/${USER}/face/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
      await kit.driver.put(orphan, Buffer.from('huerfano'), 'image/jpeg');
      // Y uno de OTRA persona, que no se toca.
      const foreign = `users/${OTHER_USER}/face/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;
      await kit.driver.put(foreign, Buffer.from('ajeno'), 'image/jpeg');

      await service.revokeOwnConsent(actor());

      expect([...kit.driver.objects.keys()]).toEqual([foreign]);
    });

    it('si el borrado compensatorio falla, queda registrado en el log (y el prefijo se barre en la próxima purga)', async () => {
      const { service, repository, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      repository.failStoreWith = new Error('db caída');
      const warn = jest
        .spyOn(
          (service as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);
      jest.spyOn(kit.media, 'deleteImage').mockResolvedValue(false);

      await expect(service.enroll(actor(), file(), 'front')).rejects.toThrow(
        'db caída',
      );

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('recorte biométrico sin fila'),
      );
      warn.mockRestore();
    });

    it('un listado que falla no rompe la revocación', async () => {
      const { service, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      jest
        .spyOn(kit.media, 'listKeys')
        .mockRejectedValue(new Error('r2 caído'));
      const result = await service.revokeOwnConsent(actor());
      expect(result.changed).toBe(true);
    });
  });

  describe('consentimiento y poses por condominio', () => {
    it('aceptar en el condominio B no revoca el de A ni traspasa sus poses', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      const inB = actor({ organizationId: OTHER_ORG });

      await consent(service, inB);

      const inA = repository.consents.filter((c) => c.organizationId === ORG);
      expect(inA).toHaveLength(1);
      expect(inA[0].revokedAt).toBeNull();
      expect(
        repository.enrollments.filter(
          (e) => e.active && e.organizationId === ORG,
        ),
      ).toHaveLength(1);
      const stateB = await service.getState(inB);
      expect(stateB.enrollments).toEqual([]);
    });

    it('revocar en A no toca el consentimiento ni las poses de B', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      const inB = actor({ organizationId: OTHER_ORG });
      await consent(service);
      await consent(service, inB);
      await service.enroll(actor(), file(), 'front');
      await service.enroll(inB, file(), 'front');

      await service.revokeOwnConsent(actor());

      const open = repository.consents.filter((c) => c.revokedAt === null);
      expect(open.map((c) => c.organizationId)).toEqual([OTHER_ORG]);
      expect(
        repository.enrollments
          .filter((e) => e.active)
          .map((e) => e.organizationId),
      ).toEqual([OTHER_ORG]);
    });

    it('la revocación de administración queda acotada al condominio del actor', async () => {
      const { service, repository } = build();
      repository.consents.push(
        baseConsent('cA', USER, ORG),
        baseConsent('cB', USER, OTHER_ORG),
      );
      await service.revokeForAdmin(
        actor({
          userId: ADMIN,
          permissionNames: new Set(['biometrics.manage']),
        }),
        USER,
      );
      expect(
        repository.consents.map((c) => [c.id, c.revokedAt === null]),
      ).toEqual([
        ['cA', false],
        ['cB', true],
      ]);
    });
  });

  describe('borrar una pose', () => {
    it('purga esa pose (vector y recorte) y devuelve el estado', async () => {
      const { service, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      const first = await service.enroll(actor(), file(), 'front');
      await service.enroll(actor(), file(), 'left');
      if (first.kind !== 'enrolled') throw new Error('debía registrar');

      const result = await service.deleteEnrollment(
        actor(),
        first.enrollment.id,
      );

      expect(result.state.enrollments.map((e) => e.pose)).toEqual(['left']);
      expect(kit.driver.objects.size).toBe(1);
    });

    it('funciona con el interruptor apagado', async () => {
      const { service, repository } = build({
        FACE_ENROLLMENT_ENABLED: 'false',
      });
      repository.enrollments.push({
        id: 'e1',
        organizationId: ORG,
        userId: USER,
        consentId: 'c1',
        pose: 'front',
        model: 'm',
        quality: 0.9,
        source: 'selfie',
        createdAt: new Date(),
        active: true,
        photoKey: null,
        embedding: null,
      });
      await expect(
        service.deleteEnrollment(actor(), 'e1'),
      ).resolves.toBeDefined();
    });

    it('404 si la pose es de otra persona, de otro condominio, ya está purgada o no existe', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      repository.ages.set(OTHER_USER, 40);
      await consent(service, actor({ userId: OTHER_USER }));
      const theirs = await service.enroll(
        actor({ userId: OTHER_USER }),
        file(),
        'front',
      );
      if (theirs.kind !== 'enrolled') throw new Error('debía registrar');

      await expect(
        service.deleteEnrollment(actor(), theirs.enrollment.id),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.deleteEnrollment(
          actor({ userId: OTHER_USER, organizationId: OTHER_ORG }),
          theirs.enrollment.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.deleteEnrollment(actor(), 'no-existe'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await service.deleteEnrollment(
        actor({ userId: OTHER_USER }),
        theirs.enrollment.id,
      );
      await expect(
        service.deleteEnrollment(
          actor({ userId: OTHER_USER }),
          theirs.enrollment.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('leer el recorte propio', () => {
    it('devuelve los bytes del recorte propio y null para el ajeno o el purgado', async () => {
      const { service, repository, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      const own = await service.enroll(actor(), file(), 'front');
      if (own.kind !== 'enrolled') throw new Error('debía registrar');

      await expect(
        service.readOwnImage(actor(), own.enrollment.id),
      ).resolves.toMatchObject({ contentType: 'image/jpeg' });
      repository.ages.set(OTHER_USER, 40);
      await expect(
        service.readOwnImage(actor({ userId: OTHER_USER }), own.enrollment.id),
      ).resolves.toBeNull();
      await service.deleteEnrollment(actor(), own.enrollment.id);
      await expect(
        service.readOwnImage(actor(), own.enrollment.id),
      ).resolves.toBeNull();
    });
  });

  describe('administración', () => {
    const admin = (overrides: Partial<TenantActor> = {}) =>
      actor({
        userId: ADMIN,
        permissionNames: new Set(['biometrics.manage']),
        ...overrides,
      });

    it('lista acotado al condominio del actor y sin datos del rostro', async () => {
      const { service, repository } = build();
      repository.consents.push(
        baseConsent('c1', USER, ORG),
        baseConsent('c2', OTHER_USER, OTHER_ORG),
      );

      const page = await service.listConsentedUsers(admin(), {
        page: 1,
        limit: 25,
      });

      expect(repository.listConsentedUsers).toHaveBeenCalledWith(
        ORG,
        CURRENT,
        25,
        0,
        undefined,
      );
      expect(page.total).toBe(1);
      expect(page.items[0]).toEqual({
        userId: USER,
        name: expect.any(String) as string,
        organization: { id: ORG, name: expect.any(String) as string },
        unit: { id: 'unit-1', identifier: 'A-101' },
        family: { id: 'fam-1', name: 'Familia Pérez' },
        consentGrantedAt: expect.any(Date) as Date,
        activePoses: 0,
        enrolled: false,
      });
      expect(JSON.stringify(page)).not.toMatch(/embedding|photoKey|consentId/);
    });

    it('la paginación calcula el offset; sin parámetros usa página 1 y 25', async () => {
      const { service, repository } = build();
      await service.listConsentedUsers(admin(), { page: 3, limit: 10 });
      expect(repository.listConsentedUsers).toHaveBeenLastCalledWith(
        ORG,
        CURRENT,
        10,
        20,
        undefined,
      );
      await service.listConsentedUsers(admin(), {});
      expect(repository.listConsentedUsers).toHaveBeenLastCalledWith(
        ORG,
        CURRENT,
        25,
        0,
        undefined,
      );
    });

    it('userId filtra a esa persona con la misma forma y paginación', async () => {
      const { service, repository } = build();
      repository.consents.push(
        baseConsent('c1', USER, ORG),
        baseConsent('c2', OTHER_USER, ORG),
      );

      const page = await service.listConsentedUsers(admin(), {
        userId: USER,
        page: 1,
        limit: 25,
      });

      expect(repository.listConsentedUsers).toHaveBeenCalledWith(
        ORG,
        CURRENT,
        25,
        0,
        USER,
      );
      expect(page).toMatchObject({ total: 1, page: 1, limit: 25 });
      expect(page.items.map((item) => item.userId)).toEqual([USER]);
    });

    it('userId de una persona de otro condominio o sin registro: lista vacía (sin 404)', async () => {
      const { service, repository } = build();
      repository.consents.push(baseConsent('c2', OTHER_USER, OTHER_ORG));

      const page = await service.listConsentedUsers(admin(), {
        userId: OTHER_USER,
      });

      expect(page).toEqual({ items: [], total: 0, page: 1, limit: 25 });
    });

    it('el super-admin ve todos los condominios y cada fila dice cuál', async () => {
      const { service, repository } = build();
      repository.consents.push(
        baseConsent('c1', USER, ORG),
        baseConsent('c2', OTHER_USER, OTHER_ORG),
      );
      const page = await service.listConsentedUsers(
        admin({ organizationId: null, isSuperAdmin: true }),
        {},
      );
      expect(repository.listConsentedUsers).toHaveBeenCalledWith(
        null,
        CURRENT,
        25,
        0,
        undefined,
      );
      expect(page.items.map((item) => item.organization.id).sort()).toEqual(
        [ORG, OTHER_ORG].sort(),
      );
    });

    it('la fila de la lista no filtra campos internos (consentId) ni datos del rostro', async () => {
      const { service, repository } = build();
      repository.consents.push(baseConsent('c1', USER, ORG));
      const page = await service.listConsentedUsers(admin(), {});
      expect(Object.keys(page.items[0]).sort()).toEqual(
        [
          'activePoses',
          'consentGrantedAt',
          'enrolled',
          'family',
          'name',
          'organization',
          'unit',
          'userId',
        ].sort(),
      );
    });

    it('revoca y purga a pedido de la persona (admin_on_request, con el actor)', async () => {
      const { service, repository, kit, analyzeFace } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');

      const result = await service.revokeForAdmin(
        admin(),
        USER,
        '  Lo pidió por escrito  ',
      );

      expect(result).toMatchObject({
        userId: USER,
        revoked: true,
        purgedEnrollments: 1,
        note: 'Lo pidió por escrito',
      });
      expect(repository.consents[0]).toMatchObject({
        revokeReason: 'admin_on_request',
        revokedById: ADMIN,
      });
      expect(kit.driver.objects.size).toBe(0);
    });

    it('la nota se acota a 300 caracteres', async () => {
      const { service, repository } = build();
      repository.consents.push(baseConsent('c1', USER, ORG));
      const result = await service.revokeForAdmin(
        admin(),
        USER,
        'x'.repeat(500),
      );
      expect(result.note).toHaveLength(300);
    });

    it('404 si la persona no tiene biometría en el condominio del actor (otra organización o inexistente)', async () => {
      const { service, repository } = build();
      repository.consents.push(baseConsent('c2', OTHER_USER, OTHER_ORG));

      await expect(
        service.revokeForAdmin(admin(), OTHER_USER),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.revokeForAdmin(admin(), 'nadie'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('es idempotente: ya revocado responde revoked:false', async () => {
      const { service, repository } = build();
      repository.consents.push({
        ...baseConsent('c1', USER, ORG),
        revokedAt: new Date(),
      });
      await expect(
        service.revokeForAdmin(admin(), USER),
      ).resolves.toMatchObject({
        revoked: false,
        purgedEnrollments: 0,
      });
    });

    describe('el super-administrador debe indicar el condominio al revocar', () => {
      const superAdmin = () =>
        admin({ organizationId: null, isSuperAdmin: true });

      it('funciona con el interruptor apagado y alcanza cualquier condominio SI lo indica', async () => {
        const { service, repository } = build({});
        repository.consents.push(baseConsent('c2', OTHER_USER, OTHER_ORG));
        await expect(
          service.revokeForAdmin(
            superAdmin(),
            OTHER_USER,
            undefined,
            OTHER_ORG,
          ),
        ).resolves.toMatchObject({ revoked: true });
      });

      it('sin organizationId: 400 y no se toca nada', async () => {
        const { service, repository } = build();
        repository.consents.push(baseConsent('c2', OTHER_USER, OTHER_ORG));
        await expect(
          service.revokeForAdmin(superAdmin(), OTHER_USER),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(repository.consents[0].revokedAt).toBeNull();
      });

      it('la misma persona con consentimiento en dos condominios: revoca SOLO el indicado', async () => {
        const { service, repository } = build();
        repository.consents.push(
          baseConsent('c1', USER, ORG),
          baseConsent('c3', USER, OTHER_ORG),
        );
        await service.revokeForAdmin(superAdmin(), USER, undefined, OTHER_ORG);
        const byId = (id: string) =>
          repository.consents.find((c) => c.id === id);
        expect(byId('c3')?.revokedAt).not.toBeNull();
        expect(byId('c1')?.revokedAt).toBeNull();
      });

      it('un condominio donde la persona no tiene consentimiento: 404', async () => {
        const { service, repository } = build();
        repository.consents.push(baseConsent('c1', USER, ORG));
        await expect(
          service.revokeForAdmin(superAdmin(), USER, undefined, OTHER_ORG),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(repository.consents[0].revokedAt).toBeNull();
      });

      it('el administrador de condominio usa SIEMPRE el de su sesión: un organizationId ajeno se ignora', async () => {
        const { service, repository } = build();
        repository.consents.push(
          baseConsent('c1', USER, ORG),
          baseConsent('c3', USER, OTHER_ORG),
        );
        await service.revokeForAdmin(admin(), USER, undefined, OTHER_ORG);
        const byId = (id: string) =>
          repository.consents.find((c) => c.id === id);
        expect(byId('c1')?.revokedAt).not.toBeNull();
        expect(byId('c3')?.revokedAt).toBeNull();
      });
    });

    it('un administrador sin condominio (no super-admin) recibe 403', async () => {
      const { service } = build();
      await expect(
        service.listConsentedUsers(admin({ organizationId: null }), {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('avisos por correo', () => {
    const admin = () =>
      actor({
        userId: ADMIN,
        permissionNames: new Set(['biometrics.manage']),
      });

    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    it('otorgar un consentimiento NUEVO avisa exactamente una vez, tras confirmarlo', async () => {
      const { service, repository, mail } = build();
      const grant = jest.spyOn(repository, 'grantConsent');

      await consent(service);

      expect(mail.faceConsentGranted).toHaveBeenCalledTimes(1);
      expect(mail.faceConsentGranted).toHaveBeenCalledWith(USER);
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
      // Después de que el repositorio (la transacción) terminó.
      expect(grant.mock.invocationCallOrder[0]).toBeLessThan(
        mail.faceConsentGranted.mock.invocationCallOrder[0],
      );
    });

    it('aceptar una versión nueva del texto (consentimiento nuevo) también avisa', async () => {
      const { service, repository, mail } = build();
      await consent(service);
      repository.consents[0].textVersion = '0.9';

      await consent(service);

      expect(mail.faceConsentGranted).toHaveBeenCalledTimes(2);
    });

    it('la repetición idempotente del consentimiento NO avisa', async () => {
      const { service, mail } = build();
      await consent(service);
      mail.faceConsentGranted.mockClear();

      const again = await consent(service);

      expect(again.changed).toBe(false);
      expect(mail.faceConsentGranted).not.toHaveBeenCalled();
    });

    it.each([
      [
        'texto no vigente',
        (service: BiometricsService) =>
          service.grantConsent(actor(), { textVersion: '0.1' }),
      ],
      [
        'sin declarar mayoría de edad',
        (service: BiometricsService) =>
          service.grantConsent(actor(), { textVersion: CURRENT }),
      ],
    ])('si otorgar falla (%s) NO avisa', async (_name, run) => {
      const { service, mail } = build();
      await expect(run(service)).rejects.toBeInstanceOf(BadRequestException);
      expect(mail.faceConsentGranted).not.toHaveBeenCalled();
    });

    it('si otorgar falla por menor de edad o interruptor apagado NO avisa', async () => {
      const young = build();
      young.repository.ages.set(USER, 15);
      await expect(consent(young.service)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(young.mail.faceConsentGranted).not.toHaveBeenCalled();

      const off = build({ FACE_ENROLLMENT_ENABLED: 'false' });
      await expect(consent(off.service)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(off.mail.faceConsentGranted).not.toHaveBeenCalled();
    });

    it('si el repositorio rechaza al otorgar, NO avisa', async () => {
      const { service, repository, mail } = build();
      jest
        .spyOn(repository, 'grantConsent')
        .mockRejectedValue(new Error('base caída'));
      await expect(consent(service)).rejects.toThrow('base caída');
      expect(mail.faceConsentGranted).not.toHaveBeenCalled();
    });

    it('revocar el propio consentimiento avisa una vez con by self, tras confirmar', async () => {
      const { service, repository, mail } = build();
      repository.consents.push(baseConsent('c1', USER, ORG));
      const revoke = jest.spyOn(repository, 'revokeAndPurge');

      await service.revokeOwnConsent(actor());

      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(1);
      expect(mail.faceConsentRevoked).toHaveBeenCalledWith(USER, 'self');
      expect(mail.faceConsentGranted).not.toHaveBeenCalled();
      expect(revoke.mock.invocationCallOrder[0]).toBeLessThan(
        mail.faceConsentRevoked.mock.invocationCallOrder[0],
      );
    });

    it('revocar lo propio avisa aunque R2 falle al borrar el recorte', async () => {
      const { service, kit, analyzeFace, mail } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      const [key] = [...kit.driver.objects.keys()];
      kit.driver.failDeleteOf.add(key);

      await service.revokeOwnConsent(actor());

      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(1);
    });

    it('revocar lo propio sin nada que revocar (idempotente) NO avisa', async () => {
      const { service, mail } = build();
      await service.revokeOwnConsent(actor());
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();

      const { service: again, repository, mail: mail2 } = build();
      repository.consents.push(baseConsent('c1', USER, ORG));
      await again.revokeOwnConsent(actor());
      mail2.faceConsentRevoked.mockClear();
      await again.revokeOwnConsent(actor());
      expect(mail2.faceConsentRevoked).not.toHaveBeenCalled();
    });

    it('si la revocación propia falla, NO avisa', async () => {
      const { service, repository, mail } = build();
      jest
        .spyOn(repository, 'revokeAndPurge')
        .mockRejectedValue(new Error('base caída'));
      await expect(service.revokeOwnConsent(actor())).rejects.toThrow(
        'base caída',
      );
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
    });

    it('la administración revoca: avisa una vez a la PERSONA con by administration, tras confirmar', async () => {
      const { service, repository, mail } = build();
      repository.consents.push(baseConsent('c1', USER, ORG));
      const revoke = jest.spyOn(repository, 'revokeAndPurge');

      await service.revokeForAdmin(admin(), USER, 'a pedido');

      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(1);
      expect(mail.faceConsentRevoked).toHaveBeenCalledWith(
        USER,
        'administration',
      );
      expect(revoke.mock.invocationCallOrder[0]).toBeLessThan(
        mail.faceConsentRevoked.mock.invocationCallOrder[0],
      );
    });

    it('revocación de administración: la repetición idempotente NO avisa', async () => {
      const { service, repository, mail } = build();
      repository.consents.push({
        ...baseConsent('c1', USER, ORG),
        revokedAt: new Date(),
      });
      await service.revokeForAdmin(admin(), USER);
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
    });

    it('revocación de administración: 404 o fallo NO avisan', async () => {
      const { service, repository, mail } = build();
      await expect(
        service.revokeForAdmin(admin(), USER),
      ).rejects.toBeInstanceOf(NotFoundException);
      repository.consents.push(baseConsent('c1', USER, ORG));
      jest
        .spyOn(repository, 'revokeAndPurge')
        .mockRejectedValue(new Error('base caída'));
      await expect(service.revokeForAdmin(admin(), USER)).rejects.toThrow(
        'base caída',
      );
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
    });

    it('borrar una pose suelta NO avisa', async () => {
      const { service, repository, analyzeFace, mail } = build();
      analyzeFace.mockResolvedValue(accepted());
      await consent(service);
      await service.enroll(actor(), file(), 'front');
      await service.deleteEnrollment(actor(), repository.enrollments[0].id);
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
    });

    it('un correo que rechaza no rompe la respuesta (otorgar, revocar y revocar por administración)', async () => {
      const { service, repository, mail } = build();
      mail.faceConsentGranted.mockRejectedValue(new Error('smtp'));
      mail.faceConsentRevoked.mockRejectedValue(new Error('smtp'));

      await expect(consent(service)).resolves.toMatchObject({ changed: true });
      await expect(service.revokeOwnConsent(actor())).resolves.toMatchObject({
        changed: true,
      });
      repository.consents.push(baseConsent('c9', USER, ORG));
      await expect(
        service.revokeForAdmin(admin(), USER),
      ).resolves.toMatchObject({ revoked: true });
      // Deja pasar los `catch` pendientes: ninguno debe quedar sin manejar.
      await new Promise((resolve) => setImmediate(resolve));
      expect(mail.faceConsentGranted).toHaveBeenCalledTimes(1);
      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(2);
    });
  });

  describe('galería degradada (job de administración)', () => {
    const admin = (overrides: Partial<TenantActor> = {}) =>
      actor({
        userId: ADMIN,
        permissionNames: new Set(['biometrics.manage']),
        ...overrides,
      });
    const jobResult = {
      processed: 1,
      generated: 1,
      vectors: 6,
      skipped: 0,
      failed: 0,
      nextAfterUserId: null,
    };

    it('apagado (default): 409 FACE_DERIVED_DISABLED y no llama al job', async () => {
      const { service, derived } = build();
      derived.isEnabled.mockReturnValue(false);

      const attempt = service.regenerateDerivedGallery(admin(), {});

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toMatchObject({
        response: { code: 'FACE_DERIVED_DISABLED' },
      });
      expect(derived.regenerateForOrganization).not.toHaveBeenCalled();
    });

    it('el administrador usa SIEMPRE el condominio de su sesión (el del cliente se ignora)', async () => {
      const { service, derived } = build();
      derived.isEnabled.mockReturnValue(true);
      derived.regenerateForOrganization.mockResolvedValue(jobResult);

      const out = await service.regenerateDerivedGallery(admin(), {
        organizationId: OTHER_ORG,
        afterUserId: USER,
        limit: 5,
      });

      expect(out).toEqual({ organizationId: ORG, result: jobResult });
      expect(derived.regenerateForOrganization).toHaveBeenCalledWith(
        ORG,
        USER,
        5,
      );
    });

    it('el super-administrador debe indicar el condominio (400) y entonces lo usa', async () => {
      const { service, derived } = build();
      derived.isEnabled.mockReturnValue(true);
      derived.regenerateForOrganization.mockResolvedValue(jobResult);
      const superAdmin = admin({ organizationId: null, isSuperAdmin: true });

      await expect(
        service.regenerateDerivedGallery(superAdmin, {}),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.regenerateDerivedGallery(superAdmin, {
        organizationId: OTHER_ORG,
      });

      expect(derived.regenerateForOrganization).toHaveBeenCalledWith(
        OTHER_ORG,
        null,
        undefined,
      );
    });

    it('guardar o borrar una selfie NO dispara ninguna generación automática', async () => {
      const { service, derived } = build();
      await consent(service);

      expect(Object.keys(derived)).not.toContain('scheduleRegeneration');
      expect(derived.regenerateForOrganization).not.toHaveBeenCalled();
    });
  });
});
