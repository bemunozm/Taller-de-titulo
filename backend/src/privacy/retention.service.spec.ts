/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- `bind` sobre el driver devuelve `any` */
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import type { BiometricPurgeOutcome } from '../biometrics/biometric-purge';
import type { DisabledUserAnonymizer } from './disabled-user-anonymizer.service';
import type { MailService } from '../mail/mail.service';
import { createMediaServiceKit } from '../test-utils/media-service.fake';
import type {
  ClearedDetectionKeys,
  DetectionMediaRow,
  MediaRow,
  RetentionRepository,
} from './retention.repository';
import type { SetBasedCategory, SetBasedSweep } from './retention-sql';
import {
  RETENTION_BATCH_SIZE,
  RETENTION_MAX_BATCHES,
  RETENTION_USER_BATCH_SIZE,
  RetentionService,
  type RetentionRunSummary,
} from './retention.service';

/** Doble del repositorio: por defecto no hay nada que barrer. */
function fakeRepository() {
  return {
    withRunLock: jest.fn((work: () => Promise<unknown>) => work()),
    countSetBased: jest.fn<Promise<number>, [SetBasedSweep, number]>(() =>
      Promise.resolve(0),
    ),
    runSetBasedBatch: jest.fn<Promise<number>, [SetBasedSweep, number, number]>(
      () => Promise.resolve(0),
    ),
    findMediaBatch: jest.fn<
      Promise<MediaRow[]>,
      [SetBasedSweep, number, number, readonly string[]]
    >(() => Promise.resolve([])),
    applyMediaBatch: jest.fn<
      Promise<number>,
      [SetBasedSweep, readonly MediaRow[]]
    >((_sweep, rows) => Promise.resolve(rows.length)),
    countDetectionImages: jest.fn(() => Promise.resolve(0)),
    findDetectionImageBatch: jest.fn<
      Promise<DetectionMediaRow[]>,
      [number, number, readonly string[]]
    >(() => Promise.resolve([])),
    clearDetectionImages: jest.fn<
      Promise<number>,
      [readonly string[], ClearedDetectionKeys]
    >((ids) => Promise.resolve(ids.length)),
    countDetectionsToAnonymize: jest.fn(() => Promise.resolve(0)),
    findDetectionsToAnonymize: jest.fn<
      Promise<DetectionMediaRow[]>,
      [number, number]
    >(() => Promise.resolve([])),
    anonymizeDetections: jest.fn<
      Promise<{ detections: number; accessAttempts: number }>,
      [readonly string[], ClearedDetectionKeys]
    >((ids) => Promise.resolve({ detections: ids.length, accessAttempts: 0 })),
    anonymizeStalePassages: jest.fn(() => Promise.resolve(0)),
    countDisabledUsersToAnonymize: jest.fn(() => Promise.resolve(0)),
    findDisabledUsersToAnonymize: jest.fn<
      Promise<Array<{ id: string }>>,
      [number, number, readonly string[]]
    >(() => Promise.resolve([])),
    countInactiveBiometricConsents: jest.fn(() => Promise.resolve(0)),
    findInactiveBiometricConsents: jest.fn<
      Promise<Array<{ id: string; userId: string; organizationId: string }>>,
      [number, number, readonly string[]]
    >(() => Promise.resolve([])),
    revokeInactiveBiometrics: jest.fn<
      Promise<BiometricPurgeOutcome>,
      [string, string]
    >((userId) =>
      Promise.resolve({
        consentIds: ['c-1'],
        enrollmentsPurged: 1,
        photos: [],
        userIds: [userId],
      }),
    ),
    execute: jest.fn(() => Promise.resolve([])),
  };
}

type FakeRepository = ReturnType<typeof fakeRepository>;

function fakeAnonymizer() {
  return {
    anonymize: jest.fn((id: string, options?: { awaitNotice?: boolean }) => {
      void id;
      void options;
      return Promise.resolve({
        alreadyAnonymized: false,
        picturesDeleted: 0,
        picturePending: false,
      });
    }),
  };
}

/** Doble de `MailService`: solo los avisos de rostro que usa la retención. */
function fakeMail() {
  return {
    faceConsentRevoked: jest.fn().mockResolvedValue(undefined),
    faceConsentGranted: jest.fn().mockResolvedValue(undefined),
  };
}

function rowsOf(count: number, prefix: string): DetectionMediaRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    plateCropKey: null,
    fullFrameKey: null,
  }));
}

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const keyOf = (kind: string, n: number): string =>
  `org/${ORG}/${kind}/2026/10/01/00000000-0000-4000-8000-${String(n).padStart(12, '0')}.jpg`;
const cropKey = (n: number): string =>
  `org/${ORG}/plates/2026/10/01/00000000-0000-4000-8000-${String(n).padStart(12, '0')}-crop.jpg`;
const frameKey = (n: number): string =>
  `org/${ORG}/plates/2026/10/01/00000000-0000-4000-8000-${String(n).padStart(12, '0')}-frame.jpg`;

describe('RetentionService (Fase 4 · P7.R)', () => {
  let repository: FakeRepository;
  let kit: ReturnType<typeof createMediaServiceKit>;
  let anonymizer: ReturnType<typeof fakeAnonymizer>;
  let auditLog: jest.Mock;

  function build(env: Record<string, string> = {}): RetentionService {
    const config = { get: (name: string) => env[name] };
    return new RetentionService(
      repository as unknown as RetentionRepository,
      kit.media,
      anonymizer as unknown as DisabledUserAnonymizer,
      { log: auditLog } as unknown as AuditService,
      fakeMail() as unknown as MailService,
      config as unknown as ConfigService,
    );
  }

  function batchCallsFor(category: SetBasedCategory) {
    return repository.runSetBasedBatch.mock.calls.filter(
      ([sweep]) => sweep.category === category,
    );
  }

  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    repository = fakeRepository();
    kit = createMediaServiceKit();
    anonymizer = fakeAnonymizer();
    auditLog = jest.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('corre todas las categorías en orden: imágenes, anonimizaciones, borrados, usuarios y better-auth', async () => {
    const summary = await build().run();

    expect(summary.status).toBe('completed');
    expect(Object.keys(summary.categories)).toEqual([
      'detectionImages',
      'anomalyImages',
      'vehicleCrossingImages',
      'pedestrianPassageImages',
      'faceIdentifications',
      'visits',
      'conciergeSessions',
      'visitorVehicles',
      'detections',
      'vehicleCrossingsAnonymize',
      'anomalies',
      'pedestrianPassages',
      'householdInvitationsClosed',
      'householdInvitationsApproved',
      'notifications',
      'pushDevices',
      'biometricsInactive',
      'faceEnrollmentsPurge',
      'biometricConsentEvidence',
      'pendingActions',
      'auditLogs',
      'disabledUsers',
      'systemLogs',
      'authSessions',
      'authVerifications',
      'pendingEmailChanges',
      'authRateLimits',
    ]);
    expect(repository.withRunLock).toHaveBeenCalledTimes(1);
  });

  it('aplica los plazos del env y los defaults del §3', async () => {
    await build({
      RETENTION_VISITS_DAYS: '120',
      RETENTION_IMAGES_DAYS: '15',
      RETENTION_AUDIT_DAYS: '730',
    }).run();

    // Las categorías con imagen en R2 pasan por `findMediaBatch`; el resto por
    // `runSetBasedBatch`.
    const daysOf = (category: SetBasedCategory) =>
      (batchCallsFor(category)[0] ??
        repository.findMediaBatch.mock.calls.find(
          ([sweep]) => sweep.category === category,
        ))?.[1];
    expect(daysOf('visits')).toBe(120);
    expect(daysOf('conciergeSessions')).toBe(120);
    expect(daysOf('anomalyImages')).toBe(15);
    expect(daysOf('auditLogs')).toBe(730);
    expect(daysOf('anomalies')).toBe(90);
    // Bitácora peatonal: reutiliza los plazos de imágenes y de anomalías.
    expect(daysOf('pedestrianPassageImages')).toBe(15);
    expect(daysOf('pedestrianPassages')).toBe(90);
    expect(daysOf('notifications')).toBe(90);
    expect(daysOf('pendingActions')).toBe(90);
    expect(daysOf('systemLogs')).toBe(30);
    expect(repository.findDetectionImageBatch.mock.calls[0][0]).toBe(15);
    expect(repository.findDetectionsToAnonymize.mock.calls[0][0]).toBe(90);
    expect(repository.findDisabledUsersToAnonymize.mock.calls[0][0]).toBe(30);
  });

  describe('lotes', () => {
    it('repite el lote hasta que viene incompleto', async () => {
      const results = [RETENTION_BATCH_SIZE, RETENTION_BATCH_SIZE, 37];
      repository.runSetBasedBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'notifications' ? (results.shift() ?? 0) : 0,
        ),
      );

      const summary = await build().run();

      expect(batchCallsFor('notifications')).toHaveLength(3);
      for (const [, , limit] of batchCallsFor('notifications')) {
        expect(limit).toBe(RETENTION_BATCH_SIZE);
      }
      expect(summary.categories.notifications).toEqual({
        action: 'delete',
        days: 90,
        rows: 2 * RETENTION_BATCH_SIZE + 37,
        capped: false,
      });
    });

    it('se detiene en el tope por corrida y lo informa (capped)', async () => {
      repository.runSetBasedBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'auditLogs' ? RETENTION_BATCH_SIZE : 0,
        ),
      );

      const summary = await build().run();

      expect(batchCallsFor('auditLogs')).toHaveLength(RETENTION_MAX_BATCHES);
      expect(summary.categories.auditLogs).toMatchObject({
        rows: RETENTION_MAX_BATCHES * RETENTION_BATCH_SIZE,
        capped: true,
      });
    });

    it('idempotente: una segunda corrida sin pendientes no escribe nada', async () => {
      // "Tabla" en memoria de visitas por anonimizar: el lote consume lo
      // pendiente y lo ya anonimizado no vuelve a contar.
      let pendingVisits = 1_234;
      repository.runSetBasedBatch.mockImplementation((sweep, _days, limit) => {
        if (sweep.category !== 'visits') {
          return Promise.resolve(0);
        }
        const affected = Math.min(limit, pendingVisits);
        pendingVisits -= affected;
        return Promise.resolve(affected);
      });
      const service = build();

      const first = await service.run();
      const second = await service.run();

      expect(first.categories.visits?.rows).toBe(1_234);
      expect(second.categories.visits?.rows).toBe(0);
      expect(
        Object.values(second.categories).every((result) => result.rows === 0),
      ).toBe(true);
    });
  });

  describe('dry-run (RETENTION_DRY_RUN=true)', () => {
    it('solo cuenta: no ejecuta lotes, no borra en R2 ni anonimiza usuarios', async () => {
      repository.countSetBased.mockImplementation((sweep) =>
        Promise.resolve(sweep.category === 'visits' ? 12 : 1),
      );
      const deleteMany = jest.spyOn(kit.driver, 'deleteMany');
      repository.countDetectionImages.mockResolvedValue(7);
      repository.countDetectionsToAnonymize.mockResolvedValue(5);
      repository.countDisabledUsersToAnonymize.mockResolvedValue(2);

      const summary = await build({ RETENTION_DRY_RUN: 'true' }).run();

      expect(summary.dryRun).toBe(true);
      expect(repository.runSetBasedBatch).not.toHaveBeenCalled();
      expect(repository.findDetectionImageBatch).not.toHaveBeenCalled();
      expect(repository.clearDetectionImages).not.toHaveBeenCalled();
      expect(repository.findDetectionsToAnonymize).not.toHaveBeenCalled();
      expect(repository.anonymizeDetections).not.toHaveBeenCalled();
      expect(repository.findDisabledUsersToAnonymize).not.toHaveBeenCalled();
      expect(repository.findMediaBatch).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
      expect(anonymizer.anonymize).not.toHaveBeenCalled();
      expect(summary.categories.visits?.rows).toBe(12);
      expect(summary.categories.detectionImages?.rows).toBe(7);
      expect(summary.categories.detections?.rows).toBe(5);
      expect(summary.categories.disabledUsers?.rows).toBe(2);
      expect(summary.categories.notifications?.rows).toBe(1);
    });

    it('biometría inactiva: en dry-run solo cuenta', async () => {
      repository.countInactiveBiometricConsents.mockResolvedValue(4);
      const summary = await build({ RETENTION_DRY_RUN: 'true' }).run();
      expect(summary.categories.biometricsInactive).toMatchObject({
        action: 'purge-images',
        days: 365,
        rows: 4,
      });
      expect(repository.findInactiveBiometricConsents).not.toHaveBeenCalled();
      expect(repository.revokeInactiveBiometrics).not.toHaveBeenCalled();
    });

    it('queda registrado en la auditoría como dry-run', async () => {
      await build({ RETENTION_DRY_RUN: 'true' }).run();

      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          module: AuditModule.PRIVACY,
          action: AuditAction.RETENTION_SWEEP,
          organizationId: null,
          description: 'Barrido de retención (dry-run: sin cambios)',
          newValue: expect.objectContaining({ dryRun: true }) as unknown,
        }),
      );
    });
  });

  it('evidencia del consentimiento biométrico: usa RETENTION_BIOMETRIC_EVIDENCE_DAYS (también 0) y su default de 365', async () => {
    await build().run();
    expect(
      batchCallsFor('biometricConsentEvidence').map(([, days]) => days),
    ).toEqual([365]);

    repository = fakeRepository();
    await build({ RETENTION_BIOMETRIC_EVIDENCE_DAYS: '0' }).run();
    expect(
      batchCallsFor('biometricConsentEvidence').map(([, days]) => days),
    ).toEqual([0]);

    repository = fakeRepository();
    const dry = await build({
      RETENTION_BIOMETRIC_EVIDENCE_DAYS: '30',
      RETENTION_DRY_RUN: 'true',
    }).run();
    expect(dry.categories.biometricConsentEvidence).toMatchObject({
      action: 'anonymize',
      days: 30,
    });
    expect(batchCallsFor('biometricConsentEvidence')).toHaveLength(0);
  });

  it('con RETENTION_ENABLED=false la evidencia del consentimiento NO se barre (dato personal)', async () => {
    const summary = await build({ RETENTION_ENABLED: 'false' }).run();
    expect(summary.categories).not.toHaveProperty('biometricConsentEvidence');
    expect(batchCallsFor('biometricConsentEvidence')).toHaveLength(0);
  });

  it('RETENTION_ENABLED=false: solo corre la limpieza técnica (push_devices, system_logs y better-auth)', async () => {
    const summary = await build({ RETENTION_ENABLED: 'false' }).run();

    expect(summary.status).toBe('completed');
    expect(summary.personalDataEnabled).toBe(false);
    expect(Object.keys(summary.categories)).toEqual([
      'pushDevices',
      'faceEnrollmentsPurge',
      'systemLogs',
      'authSessions',
      'authVerifications',
      'pendingEmailChanges',
      'authRateLimits',
    ]);
    // `faceEnrollmentsPurge` tiene objeto en R2: va por el camino con medios
    // (findMediaBatch), no por runSetBasedBatch.
    expect(repository.findMediaBatch).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'faceEnrollmentsPurge' }),
      0,
      expect.any(Number),
      [],
    );
    expect(
      repository.runSetBasedBatch.mock.calls.map(([sweep]) => sweep.category),
    ).toEqual([
      'pushDevices',
      'systemLogs',
      'authSessions',
      'authVerifications',
      'pendingEmailChanges',
      'authRateLimits',
    ]);
    expect(repository.findDetectionImageBatch).not.toHaveBeenCalled();
    expect(repository.findDisabledUsersToAnonymize).not.toHaveBeenCalled();
    expect(anonymizer.anonymize).not.toHaveBeenCalled();
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it('run({ dryRun }) pisa RETENTION_DRY_RUN en esa corrida (script manual)', async () => {
    const service = build({ RETENTION_DRY_RUN: 'false' });

    const dry = await service.run({ dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(repository.runSetBasedBatch).not.toHaveBeenCalled();

    const applied = await build({ RETENTION_DRY_RUN: 'true' }).run({
      dryRun: false,
    });
    expect(applied.dryRun).toBe(false);
    expect(repository.runSetBasedBatch).toHaveBeenCalled();
  });

  describe('imágenes de detecciones en R2 (borrado por clave)', () => {
    it('recuperación: R2 borró pero el UPDATE falló -> el siguiente barrido reintenta con objetos inexistentes (borrado idempotente) y limpia las claves', async () => {
      [cropKey(1), frameKey(1)].forEach(kit.seed);
      const row = {
        id: 'a',
        plateCropKey: cropKey(1),
        fullFrameKey: frameKey(1),
      };
      repository.findDetectionImageBatch.mockResolvedValue([row]);
      repository.clearDetectionImages.mockRejectedValueOnce(
        new Error('cannot cast type integer to uuid[]'),
      );

      // Corrida 1: los objetos se borran y el UPDATE falla (la fila conserva las claves).
      await build().run();
      expect(kit.driver.objects.size).toBe(0);

      // Corrida 2: la fila sigue con sus claves; borrar lo inexistente no falla.
      repository.clearDetectionImages.mockClear();
      const summary = await build().run();

      expect(repository.clearDetectionImages).toHaveBeenCalledWith(
        ['a'],
        expect.objectContaining({ cropIds: ['a'], frameIds: ['a'] }),
      );
      expect(summary.categories.detectionImages).toMatchObject({
        imagesPending: 0,
      });
    });

    it('borra el recorte y el cuadro en R2 y limpia legacy + claves de lo borrado', async () => {
      [cropKey(1), frameKey(1), frameKey(2)].forEach(kit.seed);
      repository.findDetectionImageBatch.mockResolvedValueOnce([
        { id: 'a', plateCropKey: cropKey(1), fullFrameKey: frameKey(1) },
        { id: 'b', plateCropKey: null, fullFrameKey: frameKey(2) },
        { id: 'c', plateCropKey: null, fullFrameKey: null },
      ]);

      const summary = await build().run();

      expect(kit.driver.objects.size).toBe(0);
      expect(repository.clearDetectionImages).toHaveBeenCalledWith(
        ['a', 'b', 'c'],
        expect.objectContaining({
          cropIds: ['a', 'b', 'c'],
          frameIds: ['a', 'b', 'c'],
        }),
      );
      expect(summary.categories.detectionImages).toMatchObject({
        rows: 3,
        imagesDeleted: 3,
        imagesPending: 0,
        capped: false,
      });
    });

    it('un fallo de R2 no frena el barrido: conserva ESA clave y no la repite en la corrida', async () => {
      [cropKey(1), frameKey(1), cropKey(2)].forEach(kit.seed);
      kit.driver.failDeleteOf.add(frameKey(1));
      repository.findDetectionImageBatch.mockResolvedValueOnce([
        { id: 'a', plateCropKey: cropKey(1), fullFrameKey: frameKey(1) },
        { id: 'b', plateCropKey: cropKey(2), fullFrameKey: null },
      ]);

      const summary = await build().run();

      // El recorte de 'a' sí se vació; su cuadro conserva la clave.
      expect(repository.clearDetectionImages).toHaveBeenCalledWith(
        ['a', 'b'],
        expect.objectContaining({ cropIds: ['a', 'b'], frameIds: ['b'] }),
      );
      expect(kit.driver.objects.has(frameKey(1))).toBe(true);
      expect(summary.categories.detectionImages).toMatchObject({
        imagesDeleted: 2,
        imagesPending: 1,
      });
    });

    it('los ids que fallaron se excluyen de los lotes siguientes', async () => {
      const full = rowsOf(RETENTION_BATCH_SIZE, 'img');
      full[0] = { id: 'img-0', plateCropKey: null, fullFrameKey: frameKey(7) };
      kit.seed(frameKey(7));
      kit.driver.failDeleteOf.add(frameKey(7));
      repository.findDetectionImageBatch
        .mockResolvedValueOnce(full)
        .mockResolvedValueOnce([]);

      const summary = await build().run();

      expect(repository.findDetectionImageBatch).toHaveBeenCalledTimes(2);
      expect(repository.findDetectionImageBatch.mock.calls[1][2]).toEqual([
        'img-0',
      ]);
      expect(summary.categories.detectionImages).toMatchObject({
        imagesDeleted: 0,
        imagesPending: 1,
      });
    });
  });

  describe('anomalías y pasos peatonales en R2', () => {
    const sweepOfCategory = (category: SetBasedCategory) =>
      repository.findMediaBatch.mock.calls.find(
        ([sweep]) => sweep.category === category,
      );

    it('imágenes (30 d): borra el objeto y vacía clave + legacy; una fila solo legacy se vacía sin tocar R2', async () => {
      kit.seed(keyOf('anomalies', 1));
      repository.findMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'anomalyImages'
            ? [
                { id: 'a1', mediaKey: keyOf('anomalies', 1) },
                { id: 'a2', mediaKey: null },
              ]
            : [],
        ),
      );

      const summary = await build().run();

      expect(sweepOfCategory('anomalyImages')?.[1]).toBe(30);
      expect(kit.driver.objects.size).toBe(0);
      const [sweep, ids] = repository.applyMediaBatch.mock.calls.find(
        ([s]) => s.category === 'anomalyImages',
      )!;
      expect(sweep.action).toBe('purge-images');
      expect(ids.map((row) => row.id)).toEqual(['a1', 'a2']);
      expect(summary.categories.anomalyImages).toMatchObject({
        rows: 2,
        imagesDeleted: 1,
        imagesPending: 0,
      });
    });

    it('carrera con el traspaso: la clave cambió tras la lectura -> la fila NO se da por limpia y la siguiente corrida borra ese objeto', async () => {
      const late = keyOf('anomalies', 7);
      kit.seed(late);
      // Corrida 1: se lee SIN clave (recorte solo en legacy); el UPDATE condicionado
      // a NULL no afecta la fila porque el traspaso fijó la clave entretanto.
      repository.findMediaBatch.mockImplementationOnce((sweep) =>
        Promise.resolve(
          sweep.category === 'anomalyImages'
            ? [{ id: 'a7', mediaKey: null }]
            : [],
        ),
      );
      repository.applyMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(sweep.category === 'anomalyImages' ? 0 : 0),
      );

      const first = await build().run();

      const call = repository.applyMediaBatch.mock.calls.find(
        ([s]) => s.category === 'anomalyImages',
      )!;
      expect(call[1]).toEqual([{ id: 'a7', mediaKey: null }]);
      expect(first.categories.anomalyImages).toMatchObject({ rows: 0 });
      expect(kit.driver.objects.has(late)).toBe(true);

      // Corrida 2: ahora se lee la clave nueva y el objeto se borra.
      repository.findMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'anomalyImages'
            ? [{ id: 'a7', mediaKey: late }]
            : [],
        ),
      );
      repository.applyMediaBatch.mockImplementation((_s, rows) =>
        Promise.resolve(rows.length),
      );
      await build().run();

      expect(kit.driver.objects.has(late)).toBe(false);
    });

    it('R2 falla: la fila conserva su clave (no se vacía) y no se repite en la corrida', async () => {
      kit.seed(keyOf('anomalies', 1));
      kit.seed(keyOf('anomalies', 2));
      kit.driver.failDeleteOf.add(keyOf('anomalies', 1));
      repository.findMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'anomalyImages'
            ? [
                { id: 'a1', mediaKey: keyOf('anomalies', 1) },
                { id: 'a2', mediaKey: keyOf('anomalies', 2) },
              ]
            : [],
        ),
      );

      const summary = await build().run();

      const call = repository.applyMediaBatch.mock.calls.find(
        ([s]) => s.category === 'anomalyImages',
      )!;
      expect(call[1].map((row) => row.id)).toEqual(['a2']);
      expect(kit.driver.objects.has(keyOf('anomalies', 1))).toBe(true);
      expect(summary.categories.anomalyImages).toMatchObject({
        rows: 1,
        imagesDeleted: 1,
        imagesPending: 1,
      });
    });

    it('filas (90 d): borra el objeto ANTES de la fila y NO borra la fila si R2 falló', async () => {
      kit.seed(keyOf('pedestrian-passages', 1));
      kit.seed(keyOf('pedestrian-passages', 2));
      kit.driver.failDeleteOf.add(keyOf('pedestrian-passages', 2));
      const order: string[] = [];
      const original = kit.driver.deleteMany.bind(kit.driver);
      jest.spyOn(kit.driver, 'deleteMany').mockImplementation((keys) => {
        order.push('r2');
        return original(keys);
      });
      repository.applyMediaBatch.mockImplementation((sweep, rows) => {
        if (sweep.category === 'pedestrianPassages') order.push('db');
        return Promise.resolve(rows.length);
      });
      repository.findMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'pedestrianPassages'
            ? [
                { id: 'p1', mediaKey: keyOf('pedestrian-passages', 1) },
                { id: 'p2', mediaKey: keyOf('pedestrian-passages', 2) },
                { id: 'p3', mediaKey: null },
              ]
            : [],
        ),
      );

      const summary = await build().run();

      const call = repository.applyMediaBatch.mock.calls.find(
        ([s]) => s.category === 'pedestrianPassages',
      )!;
      expect(call[0].action).toBe('delete');
      expect(call[1].map((row) => row.id)).toEqual(['p1', 'p3']);
      expect(order).toEqual(['r2', 'db']);
      expect(summary.categories.pedestrianPassages).toMatchObject({
        rows: 2,
        imagesPending: 1,
      });
    });

    it('rostro del paso: borra snapshot Y rostro en R2; si falla el rostro la fila se conserva entera', async () => {
      const face = (n: number): string =>
        `${keyOf('pedestrian-passages', n).replace('.jpg', '')}-face.jpg`;
      kit.seed(keyOf('pedestrian-passages', 1));
      kit.seed(face(1));
      kit.seed(keyOf('pedestrian-passages', 2));
      kit.seed(face(2));
      kit.driver.failDeleteOf.add(face(2));
      repository.findMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(
          sweep.category === 'pedestrianPassageImages'
            ? [
                {
                  id: 'p1',
                  mediaKey: keyOf('pedestrian-passages', 1),
                  extraKeys: [face(1)],
                },
                {
                  id: 'p2',
                  mediaKey: keyOf('pedestrian-passages', 2),
                  extraKeys: [face(2)],
                },
                { id: 'p3', mediaKey: null, extraKeys: [face(3)] },
              ]
            : [],
        ),
      );

      const summary = await build().run();

      const call = repository.applyMediaBatch.mock.calls.find(
        ([s]) => s.category === 'pedestrianPassageImages',
      )!;
      // p2 conserva sus claves (el rostro no se pudo borrar); p1 y p3 se vacían.
      expect(call[1].map((row) => row.id)).toEqual(['p1', 'p3']);
      expect(kit.driver.objects.has(face(1))).toBe(false);
      expect(kit.driver.objects.has(face(2))).toBe(true);
      expect(summary.categories.pedestrianPassageImages).toMatchObject({
        rows: 2,
        imagesPending: 1,
      });
    });

    it('sin avance (todo falló en un lote lleno) corta en vez de repetirlo', async () => {
      const rows = Array.from({ length: RETENTION_BATCH_SIZE }, (_, i) => ({
        id: `p${i}`,
        mediaKey: keyOf('pedestrian-passages', i),
      }));
      rows.forEach((row) => kit.driver.failDeleteOf.add(row.mediaKey));
      repository.findMediaBatch.mockImplementation((sweep) =>
        Promise.resolve(sweep.category === 'pedestrianPassages' ? rows : []),
      );

      await build().run();

      const calls = repository.findMediaBatch.mock.calls.filter(
        ([sweep]) => sweep.category === 'pedestrianPassages',
      );
      expect(calls).toHaveLength(1);
    });
  });

  describe('detecciones e intentos', () => {
    it('borra los objetos de R2 y anonimiza con las claves liberadas; suma los intentos', async () => {
      kit.seed(cropKey(2));
      repository.findDetectionsToAnonymize.mockResolvedValueOnce([
        { id: 'd1', plateCropKey: null, fullFrameKey: null },
        { id: 'd2', plateCropKey: cropKey(2), fullFrameKey: null },
      ]);
      repository.anonymizeDetections.mockResolvedValueOnce({
        detections: 2,
        accessAttempts: 3,
      });

      const summary = await build().run();

      expect(kit.driver.objects.size).toBe(0);
      expect(repository.anonymizeDetections).toHaveBeenCalledWith(
        ['d1', 'd2'],
        expect.objectContaining({
          cropIds: ['d1', 'd2'],
          frameIds: ['d1', 'd2'],
        }),
      );
      expect(summary.categories.detections).toMatchObject({
        action: 'anonymize',
        days: 90,
        rows: 2,
        accessAttempts: 3,
      });
    });

    it('R2 falla: anonimiza igual pero conserva la clave de esa imagen (la barre detectionImages después)', async () => {
      kit.seed(frameKey(3));
      kit.driver.failDeleteOf.add(frameKey(3));
      repository.findDetectionsToAnonymize.mockResolvedValueOnce([
        { id: 'd1', plateCropKey: null, fullFrameKey: frameKey(3) },
      ]);

      const summary = await build().run();

      expect(repository.anonymizeDetections).toHaveBeenCalledWith(
        ['d1'],
        expect.objectContaining({ cropIds: ['d1'], frameIds: [] }),
      );
      expect(summary.categories.detections).toMatchObject({
        imagesPending: 1,
      });
    });

    it('al final barre las pasadas fuera de ventana con detecciones ya anonimizadas', async () => {
      await build().run();

      expect(repository.anonymizeStalePassages).toHaveBeenCalledTimes(1);
    });

    it('en dry-run no enmascara pasadas', async () => {
      await build({ RETENTION_DRY_RUN: 'true' }).run();

      expect(repository.anonymizeStalePassages).not.toHaveBeenCalled();
    });

    it('sin avance en un lote lleno (carrera) corta en vez de repetirlo', async () => {
      repository.findDetectionsToAnonymize.mockResolvedValue(
        rowsOf(RETENTION_BATCH_SIZE, 'det'),
      );
      repository.anonymizeDetections.mockResolvedValue({
        detections: 0,
        accessAttempts: 0,
      });

      await build().run();

      expect(repository.findDetectionsToAnonymize).toHaveBeenCalledTimes(1);
    });
  });

  describe('usuarios deshabilitados', () => {
    it('anonimiza cada cuenta; un fallo se cuenta y no detiene a las demás', async () => {
      repository.findDisabledUsersToAnonymize.mockResolvedValueOnce([
        { id: 'u1' },
        { id: 'u2' },
        { id: 'u3' },
      ]);
      anonymizer.anonymize.mockImplementation((id: string) =>
        id === 'u2'
          ? Promise.reject(new Error('sesiones'))
          : Promise.resolve({
              alreadyAnonymized: false,
              picturesDeleted: id === 'u1' ? 1 : 0,
              picturePending: false,
            }),
      );

      const summary = await build().run();

      expect(anonymizer.anonymize.mock.calls.map(([id]) => id)).toEqual([
        'u1',
        'u2',
        'u3',
      ]);
      // Los avisos "datos eliminados" se esperan uno por uno (en secuencia).
      expect(
        anonymizer.anonymize.mock.calls.map(([, options]) => options),
      ).toEqual([
        { awaitNotice: true },
        { awaitNotice: true },
        { awaitNotice: true },
      ]);
      expect(summary.categories.disabledUsers).toMatchObject({
        rows: 2,
        failed: 1,
        imagesDeleted: 1,
      });
    });

    it('una foto pendiente en R2 no repite la cuenta en la corrida; una ya anonimizada no suma', async () => {
      const full = Array.from(
        { length: RETENTION_USER_BATCH_SIZE },
        (_, i) => ({
          id: `u${i}`,
        }),
      );
      repository.findDisabledUsersToAnonymize
        .mockResolvedValueOnce(full)
        .mockResolvedValueOnce([]);
      anonymizer.anonymize.mockImplementation((id: string) =>
        Promise.resolve({
          alreadyAnonymized: id === 'u1',
          picturesDeleted: 0,
          picturePending: id === 'u0',
        }),
      );

      const summary = await build().run();

      expect(repository.findDisabledUsersToAnonymize.mock.calls[1][2]).toEqual([
        'u0',
      ]);
      expect(summary.categories.disabledUsers).toMatchObject({
        rows: RETENTION_USER_BATCH_SIZE - 1,
        imagesPending: 1,
      });
    });
  });

  it('una categoría que falla no detiene a las demás', async () => {
    repository.runSetBasedBatch.mockImplementation((sweep) =>
      sweep.category === 'visits'
        ? Promise.reject(new Error('deadlock detected'))
        : Promise.resolve(sweep.category === 'notifications' ? 4 : 0),
    );

    const summary = await build().run();

    expect(summary.status).toBe('completed');
    expect(summary.categories.visits).toEqual({
      action: 'anonymize',
      days: 90,
      rows: 0,
      capped: false,
      error: true,
    });
    expect(summary.categories.notifications?.rows).toBe(4);
    expect(summary.categories.authRateLimits).toBeDefined();
  });

  describe('una sola corrida a la vez', () => {
    it('si otra instancia tiene el advisory lock, se omite', async () => {
      repository.withRunLock.mockResolvedValueOnce(null);

      const summary = await build().run();

      expect(summary.status).toBe('already-running');
      expect(repository.runSetBasedBatch).not.toHaveBeenCalled();
      expect(auditLog).not.toHaveBeenCalled();
    });

    it('una segunda llamada mientras corre la primera se omite', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      repository.withRunLock.mockImplementationOnce(
        async (work: () => Promise<unknown>) => {
          await gate;
          return work();
        },
      );
      const service = build();

      const first = service.run();
      const second = await service.run();
      release();

      expect(second.status).toBe('already-running');
      expect((await first).status).toBe('completed');
    });
  });

  it('si la BD no responde, la corrida falla sin lanzar', async () => {
    repository.withRunLock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(build().run()).resolves.toMatchObject({ status: 'failed' });
  });

  it('si la auditoría falla, el resumen se devuelve igual', async () => {
    auditLog.mockRejectedValueOnce(new Error('audit down'));

    await expect(build().run()).resolves.toMatchObject({
      status: 'completed',
    });
  });

  it('el resumen (log y auditoría) solo trae conteos, nunca datos', async () => {
    repository.runSetBasedBatch.mockResolvedValue(3);

    const summary = await build().run();

    const [[entry]] = auditLog.mock.calls as [[{ newValue: unknown }]];
    expect(entry.newValue).toBe(summary);
    const allowedStrings = new Set([
      'completed',
      'delete',
      'anonymize',
      'purge-images',
      summary.startedAt,
    ]);
    const visit = (value: unknown): void => {
      if (typeof value === 'string') {
        expect(allowedStrings.has(value)).toBe(true);
      } else if (typeof value === 'object' && value !== null) {
        Object.values(value).forEach(visit);
      }
    };
    visit(summary satisfies RetentionRunSummary);
  });
});

describe('RetentionService — biometría inactiva', () => {
  it('revoca y purga cada consentimiento candidato con el plazo configurado, libera sus recortes y no repite al que falla', async () => {
    const kit = createMediaServiceKit();
    const repository = fakeRepository();
    repository.findInactiveBiometricConsents
      .mockResolvedValueOnce([
        { id: 'c-1', userId: 'u-1', organizationId: 'o-1' },
        { id: 'c-2', userId: 'u-2', organizationId: 'o-1' },
      ])
      .mockResolvedValue([]);
    repository.revokeInactiveBiometrics.mockImplementation((userId) =>
      userId === 'u-2'
        ? Promise.reject(new Error('db caída'))
        : Promise.resolve({
            consentIds: ['c-1'],
            enrollmentsPurged: 2,
            photos: [],
            userIds: [userId],
          }),
    );
    const service = new RetentionService(
      repository as unknown as RetentionRepository,
      kit.media,
      fakeAnonymizer() as unknown as DisabledUserAnonymizer,
      {
        log: jest.fn().mockResolvedValue(undefined),
      } as unknown as AuditService,
      fakeMail() as unknown as MailService,
      {
        get: (name: string) =>
          name === 'RETENTION_BIOMETRICS_INACTIVE_DAYS' ? '200' : undefined,
      } as unknown as ConfigService,
    );

    const summary = await service.run();

    expect(repository.findInactiveBiometricConsents).toHaveBeenCalledWith(
      200,
      expect.any(Number),
      expect.any(Array),
    );
    expect(repository.revokeInactiveBiometrics).toHaveBeenCalledWith(
      'u-1',
      'o-1',
    );
    expect(repository.revokeInactiveBiometrics).toHaveBeenCalledWith(
      'u-2',
      'o-1',
    );
    expect(summary.categories.biometricsInactive).toMatchObject({
      days: 200,
      rows: 1,
      failed: 1,
    });
  });

  describe('aviso por correo de la caducidad', () => {
    const candidates = [
      { id: 'c-1', userId: 'u-1', organizationId: 'o-1' },
      { id: 'c-2', userId: 'u-2', organizationId: 'o-1' },
      { id: 'c-3', userId: 'u-3', organizationId: 'o-1' },
    ];

    function setup() {
      for (const level of ['log', 'warn', 'error'] as const) {
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
      }
      const kit = createMediaServiceKit();
      const repository = fakeRepository();
      const mail = fakeMail();
      repository.findInactiveBiometricConsents
        .mockResolvedValueOnce(candidates)
        .mockResolvedValue([]);
      const service = new RetentionService(
        repository as unknown as RetentionRepository,
        kit.media,
        fakeAnonymizer() as unknown as DisabledUserAnonymizer,
        {
          log: jest.fn().mockResolvedValue(undefined),
        } as unknown as AuditService,
        mail as unknown as MailService,
        {
          get: (name: string) =>
            name === 'RETENTION_BIOMETRICS_INACTIVE_DAYS' ? '200' : undefined,
        } as unknown as ConfigService,
      );
      return { repository, mail, service };
    }

    const revoked = (userId: string): BiometricPurgeOutcome => ({
      consentIds: ['x'],
      enrollmentsPurged: 1,
      photos: [],
      userIds: [userId],
    });

    afterEach(() => jest.restoreAllMocks());

    it('avisa una vez por persona realmente revocada con by expired, DESPUÉS de su transacción y en secuencia', async () => {
      const { repository, mail, service } = setup();
      const order: string[] = [];
      repository.revokeInactiveBiometrics.mockImplementation((userId) => {
        order.push(`revoke:${userId}`);
        return Promise.resolve(revoked(userId));
      });
      mail.faceConsentRevoked.mockImplementation(async (userId: string) => {
        order.push(`mail:start:${userId}`);
        await new Promise((resolve) => setImmediate(resolve));
        order.push(`mail:end:${userId}`);
      });

      await service.run();

      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(3);
      expect(mail.faceConsentRevoked.mock.calls).toEqual([
        ['u-1', 'expired'],
        ['u-2', 'expired'],
        ['u-3', 'expired'],
      ]);
      expect(order).toEqual([
        'revoke:u-1',
        'mail:start:u-1',
        'mail:end:u-1',
        'revoke:u-2',
        'mail:start:u-2',
        'mail:end:u-2',
        'revoke:u-3',
        'mail:start:u-3',
        'mail:end:u-3',
      ]);
      expect(mail.faceConsentGranted).not.toHaveBeenCalled();
    });

    it('NO avisa si la transacción falla (y el barrido sigue con los demás)', async () => {
      const { repository, mail, service } = setup();
      repository.revokeInactiveBiometrics.mockImplementation((userId) =>
        userId === 'u-2'
          ? Promise.reject(new Error('db caída'))
          : Promise.resolve(revoked(userId)),
      );

      const summary = await service.run();

      expect(mail.faceConsentRevoked.mock.calls).toEqual([
        ['u-1', 'expired'],
        ['u-3', 'expired'],
      ]);
      expect(summary.categories.biometricsInactive).toMatchObject({
        rows: 2,
        failed: 1,
      });
    });

    it('NO avisa a quien no se revocó nada (consentimiento ya revocado por otra vía)', async () => {
      const { repository, mail, service } = setup();
      repository.revokeInactiveBiometrics.mockImplementation((userId) =>
        Promise.resolve(
          userId === 'u-2'
            ? { ...revoked(userId), consentIds: [] }
            : revoked(userId),
        ),
      );

      await service.run();

      expect(mail.faceConsentRevoked.mock.calls).toEqual([
        ['u-1', 'expired'],
        ['u-3', 'expired'],
      ]);
    });

    it('un aviso que rechaza no detiene el barrido, no cuenta como fallo y los demás salen', async () => {
      const { repository, mail, service } = setup();
      repository.revokeInactiveBiometrics.mockImplementation((userId) =>
        Promise.resolve(revoked(userId)),
      );
      mail.faceConsentRevoked.mockRejectedValueOnce(new Error('smtp'));

      const summary = await service.run();

      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(3);
      expect(summary.status).toBe('completed');
      expect(summary.categories.biometricsInactive).toMatchObject({
        rows: 3,
        failed: 0,
      });
    });

    it('avisa también cuando hay recortes por borrar en R2', async () => {
      const { repository, mail, service } = setup();
      repository.revokeInactiveBiometrics.mockImplementation((userId) =>
        Promise.resolve({
          ...revoked(userId),
          photos: [{ id: 'e-1', photoKey: 'k-1' }],
        }),
      );

      await service.run();

      expect(mail.faceConsentRevoked).toHaveBeenCalledTimes(3);
    });

    it('anonimizar cuentas deshabilitadas (otro barrido de la misma corrida) NO manda aviso de rostro', async () => {
      const { repository, mail, service } = setup();
      repository.findInactiveBiometricConsents.mockReset();
      repository.findInactiveBiometricConsents.mockResolvedValue([]);
      repository.findDisabledUsersToAnonymize
        .mockResolvedValueOnce([{ id: 'd-1' }, { id: 'd-2' }])
        .mockResolvedValue([]);

      await service.run();

      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
      expect(mail.faceConsentGranted).not.toHaveBeenCalled();
    });

    it('en dry-run no revoca y no avisa', async () => {
      const { repository, mail, service } = setup();
      repository.countInactiveBiometricConsents.mockResolvedValue(3);

      await service.run({ dryRun: true });

      expect(repository.revokeInactiveBiometrics).not.toHaveBeenCalled();
      expect(mail.faceConsentRevoked).not.toHaveBeenCalled();
    });
  });

  it('con RETENTION_ENABLED=false NO corre (es un dato personal)', async () => {
    const repository = fakeRepository();
    const service = new RetentionService(
      repository as unknown as RetentionRepository,
      createMediaServiceKit().media,
      fakeAnonymizer() as unknown as DisabledUserAnonymizer,
      {
        log: jest.fn().mockResolvedValue(undefined),
      } as unknown as AuditService,
      fakeMail() as unknown as MailService,
      {
        get: (name: string) =>
          name === 'RETENTION_ENABLED' ? 'false' : undefined,
      } as unknown as ConfigService,
    );
    const summary = await service.run();
    expect(summary.categories.biometricsInactive).toBeUndefined();
    expect(repository.findInactiveBiometricConsents).not.toHaveBeenCalled();
  });
});
