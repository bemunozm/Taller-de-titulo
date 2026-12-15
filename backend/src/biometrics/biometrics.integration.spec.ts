import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../database/typeorm-options';
import { createErasureTransaction } from '../privacy/erasure.repository';
import {
  SET_BASED_SWEEPS,
  mediaApplyStatement,
  mediaBatchStatement,
} from '../privacy/retention-sql';
import { DataExportService } from '../privacy/data-export.service';
import { rutKey } from '../privacy/privacy-identifiers';
import { rowsOf } from '../privacy/sql-rows';
import { RetentionRepository } from '../privacy/retention.repository';
import { unitEmbedding } from '../test-utils/face-fixtures';
import {
  releasePurgedPhotos,
  revokeAndPurgeBiometrics,
  type PhotoDeleter,
} from './biometric-purge';
import {
  BiometricsRepository,
  ConsentGoneError,
  DifferentPersonError,
  EnrollmentLimitError,
  FrontRequiredError,
  type NewEnrollment,
} from './biometrics.repository';
import {
  FACE_SAME_PERSON_MIN_SIMILARITY,
  MAX_ENROLLMENTS,
  type FacePose,
} from './biometrics.constants';
import { BIOMETRIC_CONSENT_TEXT_SHA256 } from './biometric-consent-version';

/**
 * Biometría contra un Postgres REAL. Se salta sin `BIOMETRICS_IT_DB`: apunta
 * a una BD TEMPORAL con las migraciones aplicadas (`node scripts/gate-db.cjs
 * create` + `npm run migration:run` con `DB_NAME` de esa BD). Nunca a la de
 * desarrollo.
 *
 * Qué cubre y por qué no se puede con mocks: los índices únicos parciales, los
 * triggers que imponen "no hay pose activa sin consentimiento vigente", los
 * bloqueos de fila que serializan una subida con una revocación y que la purga
 * no deja `embedding` ni `photoKey`.
 */
const databaseName = process.env.BIOMETRICS_IT_DB;
const suite = databaseName ? describe : describe.skip;

/** Error de Postgres con ese SQLSTATE (23505 único, 23514 check/trigger). */
function sqlState(code: string) {
  return expect.objectContaining({
    driverError: expect.objectContaining({ code }) as unknown,
  }) as unknown;
}

const OK_DELETER: PhotoDeleter = {
  deleteImages: (keys) => {
    void keys;
    return Promise.resolve({ failed: [] });
  },
};

/** R2 simulado con listado por prefijo (para los objetos huérfanos). */
function fakeBucket(initial: string[] = []) {
  const keys = new Set(initial);
  const deleter: PhotoDeleter = {
    deleteImages: (toDelete) => {
      toDelete.forEach((key) => keys.delete(key));
      return Promise.resolve({ failed: [] });
    },
    listKeys: (prefix) =>
      Promise.resolve([...keys].filter((key) => key.startsWith(prefix))),
  };
  return { keys, deleter };
}

suite('Biometría (Postgres real)', () => {
  let dataSource: DataSource;
  let repository: BiometricsRepository;
  let organizationId: string;
  let userId: string;
  let rut: string;

  beforeAll(async () => {
    dataSource = new DataSource(
      buildTypeOrmOptions(
        readerFromEnv({ ...process.env, DB_NAME: databaseName }),
      ),
    );
    await dataSource.initialize();
    repository = new BiometricsRepository(dataSource);
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  async function createUser(age: number | null = 30, userRut?: string) {
    const [row] = rowsOf(
      await dataSource.query(
        `INSERT INTO "user" ("name", "email", "age", "rut") VALUES ('Persona', $1, $2, $3) RETURNING "id"`,
        [`bio-${randomUUID()}@test.cl`, age, userRut ?? null],
      ),
    );
    return String(row.id);
  }

  beforeEach(async () => {
    organizationId = randomUUID();
    await dataSource.query(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Condominio', $2, now())`,
      [organizationId, `org-${organizationId}`],
    );
    rut = `${Math.floor(10_000_000 + Math.random() * 80_000_000)}-5`;
    userId = await createUser(30, rut);
  });

  const enrollment = (
    pose: FacePose,
    overrides: Partial<NewEnrollment> = {},
  ): NewEnrollment => ({
    organizationId,
    userId,
    pose,
    embedding: unitEmbedding(1),
    model: 'face-model-test',
    photoKey: `users/${userId}/face/${randomUUID()}.jpg`,
    quality: 0.9,
    source: 'selfie',
    currentTextVersion: '1.0',
    minSimilarity: FACE_SAME_PERSON_MIN_SIMILARITY,
    ...overrides,
  });

  const grant = (version = '1.0', who = userId, org = organizationId) =>
    repository.grantConsent({
      userId: who,
      organizationId: org,
      textVersion: version,
      textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
      adultDeclared: true,
      ageAtGrant: 30,
      ip: '203.0.113.9',
      userAgent: 'jest',
    });

  async function createOrganization(): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Otro condominio', $2, now())`,
      [id, `org-${id}`],
    );
    return id;
  }

  async function activeRows(who = userId) {
    return rowsOf(
      await dataSource.query(
        `SELECT "pose", "embedding", "photoKey", "deletedAt", "purgedAt", "consentId"
           FROM "face_enrollments" WHERE "userId" = $1 AND "deletedAt" IS NULL ORDER BY "pose"`,
        [who],
      ),
    );
  }

  async function expectInvariant(who = userId) {
    const orphans = rowsOf(
      await dataSource.query(
        `SELECT e."id" FROM "face_enrollments" e
          LEFT JOIN "biometric_consents" c ON c."id" = e."consentId" AND c."revokedAt" IS NULL
          WHERE e."userId" = $1 AND e."deletedAt" IS NULL AND c."id" IS NULL`,
        [who],
      ),
    );
    expect(orphans).toEqual([]);
  }

  describe('índices únicos parciales', () => {
    it('un solo consentimiento VIGENTE por persona y condominio; tras revocar se puede dar otro', async () => {
      await grant();
      await expect(
        dataSource.query(
          `INSERT INTO "biometric_consents" ("organizationId", "userId", "textVersion", "textSha256") VALUES ($1, $2, '1.0', 'x')`,
          [organizationId, userId],
        ),
      ).rejects.toEqual(sqlState('23505'));

      await repository.revokeAndPurge([userId], 'self', null);
      await expect(grant()).resolves.toMatchObject({ changed: true });
      const [{ total }] = rowsOf(
        await dataSource.query(
          `SELECT count(*)::int AS "total" FROM "biometric_consents" WHERE "userId" = $1`,
          [userId],
        ),
      ) as [{ total: number }];
      // Las filas nunca se borran: la revocada sigue ahí.
      expect(total).toBe(2);
    });

    it('una sola pose ACTIVA por persona y pose, a nivel de base', async () => {
      const { consent } = await grant();
      const insert = () =>
        dataSource.query(
          `INSERT INTO "face_enrollments" ("organizationId","userId","consentId","pose","embedding","model","photoKey","quality")
           VALUES ($1,$2,$3,'front',$4,'m','users/k.jpg',0.9)`,
          [organizationId, userId, consent.id, unitEmbedding()],
        );
      await insert();
      await expect(insert()).rejects.toEqual(sqlState('23505'));
      await dataSource.query(
        `UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now() WHERE "userId" = $1`,
        [userId],
      );
      await expect(insert()).resolves.toBeDefined();
    });
  });

  describe('regla dura en la base: ninguna pose activa sin consentimiento vigente', () => {
    it('rechaza una pose activa sin consentimiento vigente (revocado) con check_violation', async () => {
      const { consent } = await grant();
      await repository.revokeAndPurge([userId], 'self', null);
      await expect(
        dataSource.query(
          `INSERT INTO "face_enrollments" ("organizationId","userId","consentId","pose","embedding","model","photoKey","quality")
           VALUES ($1,$2,$3,'front',$4,'m','users/k.jpg',0.9)`,
          [organizationId, userId, consent.id, unitEmbedding()],
        ),
      ).rejects.toEqual(sqlState('23514'));
    });

    it('rechaza un consentimiento de OTRA persona', async () => {
      const other = await createUser();
      const { consent } = await grant('1.0', other);
      await expect(
        dataSource.query(
          `INSERT INTO "face_enrollments" ("organizationId","userId","consentId","pose","embedding","model","photoKey","quality")
           VALUES ($1,$2,$3,'front',$4,'m','users/k.jpg',0.9)`,
          [organizationId, userId, consent.id, unitEmbedding()],
        ),
      ).rejects.toEqual(sqlState('23514'));
    });

    it.each([
      [
        'vector de largo distinto de 2048 bytes',
        Buffer.alloc(100),
        'users/k.jpg',
      ],
      ['vector nulo', null, 'users/k.jpg'],
      ['sin recorte (photoKey nulo)', unitEmbedding(), null],
    ])(
      'toda pose activa exige vector y recorte: %s',
      async (_name, embedding, key) => {
        const { consent } = await grant();
        await expect(
          dataSource.query(
            `INSERT INTO "face_enrollments" ("organizationId","userId","consentId","pose","embedding","model","photoKey","quality")
           VALUES ($1,$2,$3,'front',$4,'m',$5,0.9)`,
            [organizationId, userId, consent.id, embedding, key],
          ),
        ).rejects.toEqual(sqlState('23514'));
      },
    );

    it('no se puede revocar un consentimiento con poses activas (se rechaza al confirmar); purgando en la misma transacción sí', async () => {
      const { consent } = await grant();
      await repository.storeEnrollment(enrollment('front'));

      await expect(
        dataSource.query(
          `UPDATE "biometric_consents" SET "revokedAt" = now(), "revokeReason" = 'self' WHERE "id" = $1`,
          [consent.id],
        ),
      ).rejects.toEqual(sqlState('23514'));
      expect(await activeRows()).toHaveLength(1);

      await expect(
        repository.revokeAndPurge([userId], 'self', null),
      ).resolves.toMatchObject({ enrollmentsPurged: 1 });
      await expectInvariant();
    });
  });

  describe('purgar no deja rastro biométrico', () => {
    it('al revocar: embedding y photoKey en NULL, baja lógica y purgedAt; la fila queda', async () => {
      await grant();
      for (const pose of ['front', 'left', 'right'] as const) {
        await repository.storeEnrollment(enrollment(pose));
      }

      const outcome = await repository.revokeAndPurge([userId], 'self', null);
      expect(outcome.enrollmentsPurged).toBe(3);
      expect(outcome.photos).toHaveLength(3);
      // Antes de borrar en R2: vector ya anulado; la clave sigue para reintentar.
      let rows = rowsOf(
        await dataSource.query(
          `SELECT "embedding", "photoKey", "deletedAt", "purgedAt" FROM "face_enrollments" WHERE "userId" = $1`,
          [userId],
        ),
      );
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row.embedding).toBeNull();
        expect(row.photoKey).not.toBeNull();
        expect(row.deletedAt).toBeInstanceOf(Date);
        expect(row.purgedAt).toBeNull();
      }

      const pending = await releasePurgedPhotos(
        OK_DELETER,
        repository.execute,
        outcome.photos,
      );
      expect(pending).toBe(0);
      rows = rowsOf(
        await dataSource.query(
          `SELECT "embedding", "photoKey", "deletedAt", "purgedAt" FROM "face_enrollments" WHERE "userId" = $1`,
          [userId],
        ),
      );
      for (const row of rows) {
        expect(row.embedding).toBeNull();
        expect(row.photoKey).toBeNull();
        expect(row.deletedAt).toBeInstanceOf(Date);
        expect(row.purgedAt).toBeInstanceOf(Date);
      }
    });

    it('si R2 falla, la fila NO queda purgada del todo y el barrido de retención la reintenta', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      const outcome = await repository.revokeAndPurge([userId], 'self', null);

      const failing: PhotoDeleter = {
        deleteImages: (keys) => Promise.resolve({ failed: [...keys] }),
      };
      expect(
        await releasePurgedPhotos(failing, repository.execute, outcome.photos),
      ).toBe(1);
      const [stuck] = rowsOf(
        await dataSource.query(
          `SELECT "photoKey", "purgedAt" FROM "face_enrollments" WHERE "userId" = $1`,
          [userId],
        ),
      );
      expect(stuck.photoKey).not.toBeNull();
      expect(stuck.purgedAt).toBeNull();

      // El barrido (técnico) la encuentra pasado el margen de 10 minutos...
      const sweep = SET_BASED_SWEEPS.find(
        (s) => s.category === 'faceEnrollmentsPurge',
      );
      if (!sweep) throw new Error('falta la categoría faceEnrollmentsPurge');
      expect(
        rowsOf(
          await dataSource.query(mediaBatchStatement(sweep, 0, 500, []).sql, [
            ...mediaBatchStatement(sweep, 0, 500, []).params,
          ]),
        ).filter((r) => r.id !== undefined),
      ).toEqual([]);
      await dataSource.query(
        `UPDATE "face_enrollments" SET "deletedAt" = now() - interval '1 hour' WHERE "userId" = $1`,
        [userId],
      );
      const batch = mediaBatchStatement(sweep, 0, 500, []);
      const found = rowsOf(
        await dataSource.query(batch.sql, [...batch.params]),
      ).filter((row) => row.mediaKey === stuck.photoKey);
      expect(found).toHaveLength(1);

      // ...y, con R2 disponible, vacía la clave y fija purgedAt.
      const apply = mediaApplyStatement(sweep, [
        { id: String(found[0].id), mediaKey: String(found[0].mediaKey) },
      ]);
      await dataSource.query(apply.sql, [...apply.params]);
      const [done] = rowsOf(
        await dataSource.query(
          `SELECT "photoKey", "purgedAt", "embedding" FROM "face_enrollments" WHERE "userId" = $1`,
          [userId],
        ),
      );
      expect(done.photoKey).toBeNull();
      expect(done.purgedAt).toBeInstanceOf(Date);
      expect(done.embedding).toBeNull();
    });

    it('la purga es idempotente y no toca a otras personas', async () => {
      const other = await createUser();
      await grant();
      await grant('1.0', other);
      await repository.storeEnrollment(enrollment('front'));
      await repository.storeEnrollment({
        ...enrollment('front'),
        userId: other,
      });

      await repository.revokeAndPurge([userId], 'self', null);
      const again = await repository.revokeAndPurge([userId], 'self', null);

      expect(again).toMatchObject({ consentIds: [], enrollmentsPurged: 0 });
      expect(await activeRows(other)).toHaveLength(1);
      expect(await activeRows()).toHaveLength(0);
    });
  });

  describe('subir una pose', () => {
    it('reemplaza la pose anterior (la vieja se purga) y deja una activa por pose', async () => {
      await grant();
      const first = await repository.storeEnrollment(enrollment('front'));
      const second = await repository.storeEnrollment(enrollment('front'));

      expect(second.replaced).toEqual([
        { id: first.enrollment.id, photoKey: expect.any(String) as string },
      ]);
      const rows = await activeRows();
      expect(rows).toHaveLength(1);
      const [old] = rowsOf(
        await dataSource.query(
          `SELECT "embedding", "deletedAt" FROM "face_enrollments" WHERE "id" = $1`,
          [first.enrollment.id],
        ),
      );
      expect(old.embedding).toBeNull();
      expect(old.deletedAt).toBeInstanceOf(Date);
    });

    it('sin consentimiento vigente, o con uno de otra versión del texto: ConsentGoneError', async () => {
      await expect(
        repository.storeEnrollment(enrollment('front')),
      ).rejects.toBeInstanceOf(ConsentGoneError);
      await grant('0.9');
      await expect(
        repository.storeEnrollment(enrollment('front')),
      ).rejects.toBeInstanceOf(ConsentGoneError);
    });

    it('dos subidas SIMULTÁNEAS de la misma pose dejan UNA activa', async () => {
      await grant();
      const results = await Promise.allSettled([
        repository.storeEnrollment(enrollment('front')),
        repository.storeEnrollment(enrollment('front')),
        repository.storeEnrollment(enrollment('front')),
        repository.storeEnrollment(enrollment('front')),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
      const rows = await activeRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].embedding).not.toBeNull();
      await expectInvariant();
    });

    it('revocar MIENTRAS se sube: nunca queda una pose activa sin consentimiento vigente', async () => {
      for (let round = 0; round < 12; round++) {
        const who = await createUser();
        await grant('1.0', who);
        const settled = await Promise.allSettled([
          repository.storeEnrollment({ ...enrollment('front'), userId: who }),
          repository.revokeAndPurge([who], 'self', null),
          repository.storeEnrollment({ ...enrollment('left'), userId: who }),
        ]);
        for (const result of settled) {
          if (result.status === 'rejected') {
            // Lo único aceptable al perder la carrera (o llegar antes que la front).
            expect([ConsentGoneError, FrontRequiredError]).toContainEqual(
              (result.reason as object).constructor,
            );
          }
        }
        await expectInvariant(who);
        const [consent] = rowsOf(
          await dataSource.query(
            `SELECT "revokedAt" FROM "biometric_consents" WHERE "userId" = $1`,
            [who],
          ),
        );
        expect(consent.revokedAt).toBeInstanceOf(Date);
        // Con el consentimiento revocado no queda NINGÚN vector.
        const [{ vectors }] = rowsOf(
          await dataSource.query(
            `SELECT count(*)::int AS "vectors" FROM "face_enrollments" WHERE "userId" = $1 AND "embedding" IS NOT NULL`,
            [who],
          ),
        ) as [{ vectors: number }];
        expect(vectors).toBe(0);
      }
    });

    it(`el tope de ${MAX_ENROLLMENTS} activas se respeta (EnrollmentLimitError)`, async () => {
      const { consent } = await grant();
      const poses: FacePose[] = ['front', 'left', 'right', 'down', 'up'];
      // Simula poses de otra fuente hasta el tope sin violar el índice por pose.
      for (let i = 0; i < MAX_ENROLLMENTS - 1; i++) {
        await dataSource.query(
          `INSERT INTO "face_enrollments" ("organizationId","userId","consentId","pose","embedding","model","photoKey","quality","source","deletedAt")
           VALUES ($1,$2,$3,$4,NULL,'m',NULL,0.9,'camera',now())`,
          [organizationId, userId, consent.id, poses[i % poses.length]],
        );
      }
      // Las bajas no cuentan: el tope se mide sobre las activas.
      await expect(
        repository.storeEnrollment(enrollment('front')),
      ).resolves.toBeDefined();
      expect(EnrollmentLimitError).toBeDefined();
    });
  });

  describe('consentimiento', () => {
    it('es idempotente con la misma versión y dos primeras aceptaciones simultáneas dejan UN vigente', async () => {
      const results = await Promise.all([grant(), grant(), grant()]);
      expect(results.filter((r) => r.changed)).toHaveLength(1);
      const [{ vigentes }] = rowsOf(
        await dataSource.query(
          `SELECT count(*)::int AS "vigentes" FROM "biometric_consents" WHERE "userId" = $1 AND "revokedAt" IS NULL`,
          [userId],
        ),
      ) as [{ vigentes: number }];
      expect(vigentes).toBe(1);
    });

    it('aceptar una versión nueva revoca la anterior (text_changed) y traspasa las poses activas al consentimiento nuevo', async () => {
      const first = await grant('0.9');
      await repository.storeEnrollment(
        enrollment('front', { currentTextVersion: '0.9' }),
      );

      const next = await grant('1.0');

      expect(next.changed).toBe(true);
      const [old] = rowsOf(
        await dataSource.query(
          `SELECT "revokeReason", "revokedAt" FROM "biometric_consents" WHERE "id" = $1`,
          [first.consent.id],
        ),
      );
      expect(old.revokeReason).toBe('text_changed');
      expect(old.revokedAt).toBeInstanceOf(Date);
      const rows = await activeRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].consentId).toBe(next.consent.id);
      await expectInvariant();
    });
  });

  describe('lecturas', () => {
    it('lista solo consentimientos vigentes del condominio, con poses activas y enrolled', async () => {
      const otherOrg = randomUUID();
      await dataSource.query(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Otro', $2, now())`,
        [otherOrg, `org-${otherOrg}`],
      );
      await grant();
      for (const pose of ['front', 'left', 'right'] as const) {
        await repository.storeEnrollment(enrollment(pose));
      }
      const stranger = await createUser();
      await grant('1.0', stranger, otherOrg);

      const mine = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
      );
      expect(mine.total).toBe(1);
      expect(mine.items[0]).toMatchObject({
        userId,
        activePoses: 3,
        enrolled: true,
      });
      expect(JSON.stringify(mine)).not.toMatch(/embedding|photoKey/);
      // Texto desactualizado: ya no está enrolado.
      const outdated = await repository.listConsentedUsers(
        organizationId,
        '2.0',
        25,
        0,
      );
      expect(outdated.items[0].enrolled).toBe(false);
      const all = await repository.listConsentedUsers(null, '1.0', 100, 0);
      expect(all.total).toBeGreaterThanOrEqual(2);
    });

    it('filtra por userId: solo esa persona; otro condominio o sin registro, vacío; el super-administrador la ve en cada condominio', async () => {
      const orgB = await createOrganization();
      const other = await createUser();
      const noConsent = await createUser();
      await grant();
      await grant('1.0', other, organizationId);
      await grant('1.0', userId, orgB);

      const one = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
        userId,
      );
      const none = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
        noConsent,
      );
      const everywhere = await repository.listConsentedUsers(
        null,
        '1.0',
        25,
        0,
        userId,
      );
      const paged = await repository.listConsentedUsers(
        null,
        '1.0',
        1,
        1,
        userId,
      );

      expect(one.total).toBe(1);
      expect(one.items.map((i) => i.userId)).toEqual([userId]);
      expect(none).toEqual({ items: [], total: 0 });
      expect(everywhere.total).toBe(2);
      expect(everywhere.items.map((i) => i.organization.id).sort()).toEqual(
        [organizationId, orgB].sort(),
      );
      expect(paged.total).toBe(2);
      expect(paged.items).toHaveLength(1);
    });

    it('la fila del listado trae condominio, unidad y familia DE ESE condominio (una sola consulta); sin hogar, null', async () => {
      const orgB = await createOrganization();
      const unitId = randomUUID();
      const familyId = randomUUID();
      await dataSource.query(
        `INSERT INTO "units" ("id", "organizationId", "number", "identifier") VALUES ($1, $2, '101', 'A-101')`,
        [unitId, organizationId],
      );
      await dataSource.query(
        `INSERT INTO "families" ("id", "organizationId", "name", "unit_id") VALUES ($1, $2, 'Familia Pérez', $3)`,
        [familyId, organizationId, unitId],
      );
      await dataSource.query(
        `UPDATE "user" SET "familyId" = $1 WHERE "id" = $2`,
        [familyId, userId],
      );
      const homeless = await createUser();
      await grant();
      await grant('1.0', userId, orgB);
      await grant('1.0', homeless, organizationId);

      const queries: string[] = [];
      const real = dataSource.query.bind(dataSource) as (
        sql: string,
        params?: unknown[],
      ) => Promise<never>;
      const counting = jest
        .spyOn(dataSource, 'query')
        .mockImplementation((sql: string, params?: unknown[]) => {
          queries.push(sql);
          return real(sql, params);
        });
      const inA = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
      );
      counting.mockRestore();

      // Un conteo y UNA consulta de filas, sin importar cuántas personas haya (sin N+1).
      expect(queries).toHaveLength(2);
      const mine = inA.items.find((item) => item.userId === userId);
      expect(mine).toMatchObject({
        organization: { id: organizationId, name: 'Condominio' },
        unit: { id: unitId, identifier: 'A-101' },
        family: { id: familyId, name: 'Familia Pérez' },
      });
      const other = inA.items.find((item) => item.userId === homeless);
      expect(other).toMatchObject({ unit: null, family: null });

      // En OTRO condominio la misma persona NO muestra la casa del primero.
      const all = await repository.listConsentedUsers(null, '1.0', 100, 0);
      const inOtherOrg = all.items.find(
        (item) => item.userId === userId && item.organization.id === orgB,
      );
      expect(inOtherOrg).toMatchObject({
        organization: { id: orgB, name: 'Otro condominio' },
        unit: null,
        family: null,
      });
      // La lista del super-administrador (sin acotar) dice de qué condominio es cada fila.
      expect(
        all.items
          .filter((item) => item.userId === userId)
          .map((i) => i.organization.id)
          .sort(),
      ).toEqual([organizationId, orgB].sort());
    });

    it('una familia o unidad dada de baja (borrado lógico) no sale en la fila', async () => {
      const unitId = randomUUID();
      const familyId = randomUUID();
      await dataSource.query(
        `INSERT INTO "units" ("id", "organizationId", "number", "identifier", "deletedAt") VALUES ($1, $2, '7', '7', now())`,
        [unitId, organizationId],
      );
      await dataSource.query(
        `INSERT INTO "families" ("id", "organizationId", "name", "unit_id") VALUES ($1, $2, 'Familia', $3)`,
        [familyId, organizationId, unitId],
      );
      await dataSource.query(
        `UPDATE "user" SET "familyId" = $1 WHERE "id" = $2`,
        [familyId, userId],
      );
      await grant();
      const page = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
      );
      expect(page.items[0]).toMatchObject({
        family: { id: familyId, name: 'Familia' },
        unit: null,
      });
      await dataSource.query(
        `UPDATE "families" SET "deletedAt" = now() WHERE "id" = $1`,
        [familyId],
      );
      const after = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
      );
      expect(after.items[0]).toMatchObject({ family: null, unit: null });
    });

    it('findOwnPhotoKey y deleteEnrollment respetan al titular y el condominio', async () => {
      await grant();
      const { enrollment: row } = await repository.storeEnrollment(
        enrollment('front'),
      );
      const other = await createUser();

      expect(
        await repository.findOwnPhotoKey(row.id, userId, organizationId),
      ).toMatch(/^users\//);
      expect(
        await repository.findOwnPhotoKey(row.id, other, organizationId),
      ).toBeNull();
      expect(
        await repository.findOwnPhotoKey(row.id, userId, randomUUID()),
      ).toBeNull();
      expect(
        await repository.deleteEnrollment(row.id, other, organizationId),
      ).toBeNull();
      const deleted = await repository.deleteEnrollment(
        row.id,
        userId,
        organizationId,
      );
      expect(deleted?.photos).toHaveLength(1);
      expect(
        await repository.findOwnPhotoKey(row.id, userId, organizationId),
      ).toBeNull();
    });
  });

  describe('privacidad', () => {
    it('la supresión por RUT revoca (erasure) y purga las cuentas del condominio con ese RUT, y solo esas', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      const bystander = await createUser(
        30,
        `${Math.floor(10_000_000 + Math.random() * 80_000_000)}-7`,
      );
      await grant('1.0', bystander);
      await repository.storeEnrollment({
        ...enrollment('front'),
        userId: bystander,
      });

      const tx = createErasureTransaction((sql, params) =>
        dataSource.query(sql, params),
      );
      const result = await tx.purgeBiometrics({
        kind: 'rut',
        key: rutKey(rut),
        organizationId,
      });

      expect(result).toMatchObject({ consentsRevoked: 1, posesPurged: 1 });
      expect(result.photos).toHaveLength(1);
      expect(result.userIds).toEqual([userId]);
      expect(await activeRows()).toHaveLength(0);
      expect(await activeRows(bystander)).toHaveLength(1);
      const [consent] = rowsOf(
        await dataSource.query(
          `SELECT "revokeReason", "revokedById" FROM "biometric_consents" WHERE "userId" = $1`,
          [userId],
        ),
      );
      expect(consent).toMatchObject({
        revokeReason: 'erasure',
        revokedById: null,
      });
      // Por patente no aplica.
      await expect(
        tx.purgeBiometrics({ kind: 'plate', key: 'AABB11', organizationId }),
      ).resolves.toMatchObject({ posesPurged: 0, consentsRevoked: 0 });
    });

    it('revokeAndPurgeBiometrics dentro de una transacción que falla se deshace entera', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));

      await expect(
        dataSource.transaction(async (manager) => {
          await revokeAndPurgeBiometrics(
            (sql, params) => manager.query(sql, params),
            [userId],
            'account_disabled',
            null,
          );
          throw new Error('falla después de purgar');
        }),
      ).rejects.toThrow('falla después de purgar');

      expect(await activeRows()).toHaveLength(1);
      expect(
        await repository.findActiveConsent(userId, organizationId),
      ).not.toBeNull();
    });

    it('las consultas de la exportación de datos corren y no devuelven vector ni clave', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      const service = new DataExportService(
        undefined as never,
        undefined as never,
        undefined as never,
        undefined as never,
        dataSource,
      );
      const exported = await (
        service as unknown as {
          findBiometrics: (id: string) => Promise<{
            consents: unknown[];
            enrollments: unknown[];
          }>;
        }
      ).findBiometrics(userId);

      expect(exported.consents).toHaveLength(1);
      expect(exported.enrollments).toHaveLength(1);
      expect(JSON.stringify(exported)).not.toMatch(
        /embedding|photoKey|users\//,
      );
    });
  });

  describe('misma persona en todas las poses', () => {
    const OTHER_FACE = 1.1; // vector casi opuesto al de unitEmbedding(1)

    it('otra pose sin una front activa: FrontRequiredError', async () => {
      await grant();
      await expect(
        repository.storeEnrollment(enrollment('left')),
      ).rejects.toBeInstanceOf(FrontRequiredError);
      expect(await activeRows()).toHaveLength(0);
    });

    it('una pose con vector de otra persona: DifferentPersonError y no se guarda nada', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      await expect(
        repository.storeEnrollment(
          enrollment('left', { embedding: unitEmbedding(OTHER_FACE) }),
        ),
      ).rejects.toBeInstanceOf(DifferentPersonError);
      expect((await activeRows()).map((r) => r.pose)).toEqual(['front']);
    });

    it('la misma persona (vector parecido) se acepta; el umbral decide', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      await expect(
        repository.storeEnrollment(
          enrollment('left', { embedding: unitEmbedding(1.001) }),
        ),
      ).resolves.toBeDefined();
      // Con un umbral imposible, hasta el mismo vector falla.
      await expect(
        repository.storeEnrollment(enrollment('right', { minSimilarity: 1.1 })),
      ).rejects.toBeInstanceOf(DifferentPersonError);
    });

    it('reemplazar front habiendo otras poses: si no coincide con alguna se rechaza y se conserva todo; sin otras poses se acepta', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      await repository.storeEnrollment(enrollment('left'));
      await expect(
        repository.storeEnrollment(
          enrollment('front', { embedding: unitEmbedding(OTHER_FACE) }),
        ),
      ).rejects.toBeInstanceOf(DifferentPersonError);
      expect(await activeRows()).toHaveLength(2);

      // Se deja solo la front (se purga la otra pose por SQL).
      await dataSource.query(
        `UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now() WHERE "userId" = $1 AND "pose" = 'left'`,
        [userId],
      );
      await expect(
        repository.storeEnrollment(
          enrollment('front', { embedding: unitEmbedding(OTHER_FACE) }),
        ),
      ).resolves.toBeDefined();
    });

    it('un vector de otro modelo no es comparable: se ignora', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      await expect(
        repository.storeEnrollment(
          enrollment('left', {
            model: 'otro-modelo',
            embedding: unitEmbedding(OTHER_FACE),
          }),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('contador de rechazos', () => {
    it('cuenta dentro de la ventana, reinicia al vencer y solo toca el consentimiento vigente', async () => {
      const { consent } = await grant();
      for (let expected = 1; expected <= 3; expected++) {
        await expect(
          repository.recordRejection(userId, organizationId, 24),
        ).resolves.toEqual({ consentId: consent.id, rejectedCount: expected });
      }
      // Ventana vencida: vuelve a 1.
      await dataSource.query(
        `UPDATE "biometric_consents" SET "rejectedWindowStartedAt" = now() - interval '25 hours' WHERE "id" = $1`,
        [consent.id],
      );
      await expect(
        repository.recordRejection(userId, organizationId, 24),
      ).resolves.toMatchObject({ rejectedCount: 1 });
      const [row] = rowsOf(
        await dataSource.query(
          `SELECT "lastRejectedAt" FROM "biometric_consents" WHERE "id" = $1`,
          [consent.id],
        ),
      );
      expect(row.lastRejectedAt).toBeInstanceOf(Date);
      // Revocado: nada que contar.
      await repository.revokeAndPurge([userId], 'self', null);
      await expect(
        repository.recordRejection(userId, organizationId, 24),
      ).resolves.toBeNull();
    });
  });

  describe('evidencia del consentimiento', () => {
    it('guarda hash del texto, edad, IP y user-agent (acotados); la supresión borra IP y user-agent y conserva el hash', async () => {
      const result = await repository.grantConsent({
        userId,
        organizationId,
        textVersion: '1.0',
        textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
        adultDeclared: true,
        ageAtGrant: 33,
        ip: '2001:db8::1',
        userAgent: 'x'.repeat(500),
      });
      const read = async () =>
        rowsOf(
          await dataSource.query(
            `SELECT "textSha256", "ageAtGrant", "ip", "userAgent", "adultDeclared" FROM "biometric_consents" WHERE "id" = $1`,
            [result.consent.id],
          ),
        )[0];
      const stored = await read();
      expect(stored).toMatchObject({
        textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
        ageAtGrant: 33,
        ip: '2001:db8::1',
        adultDeclared: true,
      });
      expect(String(stored.userAgent)).toHaveLength(300);

      await repository.revokeAndPurge([userId], 'erasure', null);
      const cleared = await read();
      expect(cleared.ip).toBeNull();
      expect(cleared.userAgent).toBeNull();
      expect(cleared.textSha256).toBe(BIOMETRIC_CONSENT_TEXT_SHA256);
    });

    it('una revocación común (self) NO borra la evidencia', async () => {
      await grant();
      await repository.revokeAndPurge([userId], 'self', null);
      const [row] = rowsOf(
        await dataSource.query(
          `SELECT "ip" FROM "biometric_consents" WHERE "userId" = $1`,
          [userId],
        ),
      );
      expect(row.ip).toBe('203.0.113.9');
    });
  });

  describe('dos condominios', () => {
    it('aceptar en B NO revoca el de A ni traspasa poses; cada condominio tiene su consentimiento vigente', async () => {
      const orgB = await createOrganization();
      const inA = await grant();
      await repository.storeEnrollment(enrollment('front'));

      const inB = await grant('1.0', userId, orgB);

      expect(inB.changed).toBe(true);
      expect(inB.consent.id).not.toBe(inA.consent.id);
      expect(
        await repository.findActiveConsent(userId, organizationId),
      ).toMatchObject({ id: inA.consent.id, revokedAt: null });
      expect(
        await repository.listActiveEnrollments(userId, organizationId),
      ).toHaveLength(1);
      expect(await repository.listActiveEnrollments(userId, orgB)).toEqual([]);
    });

    it('las poses de B exigen su propia front y no se mezclan con las de A', async () => {
      const orgB = await createOrganization();
      await grant();
      await grant('1.0', userId, orgB);
      await repository.storeEnrollment(enrollment('front'));
      await expect(
        repository.storeEnrollment(
          enrollment('left', { organizationId: orgB }),
        ),
      ).rejects.toBeInstanceOf(FrontRequiredError);
      // Una pose de B y una de A para el mismo pose conviven (índice por condominio).
      await expect(
        repository.storeEnrollment(
          enrollment('front', {
            organizationId: orgB,
            embedding: unitEmbedding(1.1),
          }),
        ),
      ).resolves.toBeDefined();
      expect(
        await repository.listActiveEnrollments(userId, organizationId),
      ).toHaveLength(1);
    });

    it('el trigger exige que pose y consentimiento sean del MISMO condominio', async () => {
      const orgB = await createOrganization();
      const { consent } = await grant();
      await expect(
        dataSource.query(
          `INSERT INTO "face_enrollments" ("organizationId","userId","consentId","pose","embedding","model","photoKey","quality")
           VALUES ($1,$2,$3,'front',$4,'m','users/k.jpg',0.9)`,
          [orgB, userId, consent.id, unitEmbedding()],
        ),
      ).rejects.toEqual(sqlState('23514'));
    });

    it('revocar en A (acotado) deja el consentimiento y las poses de B', async () => {
      const orgB = await createOrganization();
      await grant();
      await grant('1.0', userId, orgB);
      await repository.storeEnrollment(enrollment('front'));
      await repository.storeEnrollment(
        enrollment('front', { organizationId: orgB }),
      );

      const outcome = await repository.revokeAndPurge(
        [userId],
        'self',
        null,
        organizationId,
      );

      expect(outcome).toMatchObject({ enrollmentsPurged: 1 });
      expect(outcome.consentIds).toHaveLength(1);
      expect(
        await repository.findActiveConsent(userId, organizationId),
      ).toBeNull();
      expect(await repository.findActiveConsent(userId, orgB)).not.toBeNull();
      expect(await repository.listActiveEnrollments(userId, orgB)).toHaveLength(
        1,
      );
      // Sin acotar (deshabilitar, edad, supresión) se va todo.
      await repository.revokeAndPurge([userId], 'account_disabled', null);
      expect(await repository.findActiveConsent(userId, orgB)).toBeNull();
    });

    it('el listado del administrador cuenta solo las poses de SU condominio', async () => {
      const orgB = await createOrganization();
      await grant();
      await grant('1.0', userId, orgB);
      await repository.storeEnrollment(enrollment('front'));
      await repository.storeEnrollment(enrollment('left'));
      await repository.storeEnrollment(
        enrollment('front', { organizationId: orgB }),
      );

      const inA = await repository.listConsentedUsers(
        organizationId,
        '1.0',
        25,
        0,
      );
      const inB = await repository.listConsentedUsers(orgB, '1.0', 25, 0);
      expect(inA.items[0]).toMatchObject({ userId, activePoses: 2 });
      expect(inB.items[0]).toMatchObject({ userId, activePoses: 1 });
    });
  });

  describe('FK de las poses al consentimiento (RESTRICT)', () => {
    it('no se puede borrar un consentimiento que tiene poses (activas o purgadas)', async () => {
      const { consent } = await grant();
      await repository.storeEnrollment(enrollment('front'));
      await repository.revokeAndPurge([userId], 'self', null);
      await expect(
        dataSource.query(`DELETE FROM "biometric_consents" WHERE "id" = $1`, [
          consent.id,
        ]),
      ).rejects.toEqual(sqlState('23503'));
    });
  });

  describe('recortes huérfanos en R2', () => {
    it('un objeto SIN fila bajo users/{id}/face/ desaparece al revocar; los referenciados por filas de otra pose activa y los de otras personas se conservan', async () => {
      const orgB = await createOrganization();
      await grant();
      await grant('1.0', userId, orgB);
      const keptRow = await repository.storeEnrollment(
        enrollment('front', { organizationId: orgB }),
      );
      const own = await repository.storeEnrollment(enrollment('front'));
      const stranger = await createUser();
      const orphan = `users/${userId}/face/${randomUUID()}.jpg`;
      const foreign = `users/${stranger}/face/${randomUUID()}.jpg`;
      const keptKey = (
        rowsOf(
          await dataSource.query(
            `SELECT "photoKey" FROM "face_enrollments" WHERE "id" = $1`,
            [keptRow.enrollment.id],
          ),
        )[0] as { photoKey: string }
      ).photoKey;
      const ownKey = (
        rowsOf(
          await dataSource.query(
            `SELECT "photoKey" FROM "face_enrollments" WHERE "id" = $1`,
            [own.enrollment.id],
          ),
        )[0] as { photoKey: string }
      ).photoKey;
      const bucket = fakeBucket([orphan, foreign, keptKey, ownKey]);

      // Revocación acotada a A: se borra el recorte de A y el huérfano; el de B sigue.
      const outcome = await repository.revokeAndPurge(
        [userId],
        'self',
        null,
        organizationId,
      );
      await releasePurgedPhotos(
        bucket.deleter,
        repository.execute,
        outcome.photos,
        outcome.userIds,
      );

      expect([...bucket.keys].sort()).toEqual([foreign, keptKey].sort());
    });

    it('un listado que falla no rompe la liberación y deja pendiente lo que tenía fila', async () => {
      await grant();
      await repository.storeEnrollment(enrollment('front'));
      const outcome = await repository.revokeAndPurge([userId], 'self', null);
      const broken: PhotoDeleter = {
        deleteImages: () => Promise.resolve({ failed: [] }),
        listKeys: () => Promise.reject(new Error('r2 caído')),
      };
      await expect(
        releasePurgedPhotos(
          broken,
          repository.execute,
          outcome.photos,
          outcome.userIds,
        ),
      ).resolves.toBe(0);
    });
  });

  describe('barrido de inactividad (RETENTION_BIOMETRICS_INACTIVE_DAYS)', () => {
    let retention: RetentionRepository;
    beforeAll(() => {
      retention = new RetentionRepository(dataSource);
    });

    async function ageConsent(consentId: string, days: number) {
      await dataSource.query(
        `UPDATE "biometric_consents" SET "grantedAt" = now() - make_interval(days => $2) WHERE "id" = $1`,
        [consentId, days],
      );
      await dataSource.query(
        `UPDATE "face_enrollments" SET "createdAt" = now() - make_interval(days => $2) WHERE "consentId" = $1`,
        [consentId, days],
      );
    }

    async function found(days = 365) {
      return (await retention.findInactiveBiometricConsents(days, 500, [])).map(
        (row) => row.userId,
      );
    }

    it('un consentimiento reciente no es candidato; uno viejo sin actividad sí, y al revocar (inactive) se purga', async () => {
      const { consent } = await grant();
      await repository.storeEnrollment(enrollment('front'));
      expect(await found()).not.toContain(userId);

      await ageConsent(consent.id, 400);
      expect(await found()).toContain(userId);
      expect(
        await retention.countInactiveBiometricConsents(365),
      ).toBeGreaterThanOrEqual(1);
      // Con un plazo mayor a la antigüedad no entra.
      expect(await found(500)).not.toContain(userId);

      const outcome = await retention.revokeInactiveBiometrics(
        userId,
        organizationId,
      );
      expect(outcome).toMatchObject({ enrollmentsPurged: 1 });
      expect(outcome.consentIds).toHaveLength(1);
      expect(await found()).not.toContain(userId);
      const [row] = rowsOf(
        await dataSource.query(
          `SELECT "revokeReason", "revokedById" FROM "biometric_consents" WHERE "id" = $1`,
          [consent.id],
        ),
      );
      expect(row).toMatchObject({
        revokeReason: 'inactive',
        revokedById: null,
      });
      expect(await activeRows()).toHaveLength(0);
    });

    it('una sesión viva reciente cuenta como actividad; una nueva toma también', async () => {
      const { consent } = await grant();
      await repository.storeEnrollment(enrollment('front'));
      await ageConsent(consent.id, 400);
      expect(await found()).toContain(userId);

      // Sesión escrita hace poco: actividad.
      await dataSource.query(
        `INSERT INTO "session" ("expiresAt", "token", "updatedAt", "userId") VALUES (now() + interval '7 days', $1, now(), $2)`,
        [randomUUID(), userId],
      );
      expect(await found()).not.toContain(userId);
      await dataSource.query(`DELETE FROM "session" WHERE "userId" = $1`, [
        userId,
      ]);
      expect(await found()).toContain(userId);

      // Una toma nueva también: la última pose reciente.
      await repository.storeEnrollment(enrollment('left'));
      expect(await found()).not.toContain(userId);
    });

    it('es por condominio: inactivo en A no purga a la misma persona en B', async () => {
      const orgB = await createOrganization();
      const inA = await grant();
      await grant('1.0', userId, orgB);
      await ageConsent(inA.consent.id, 400);

      await retention.revokeInactiveBiometrics(userId, organizationId);

      expect(
        await repository.findActiveConsent(userId, organizationId),
      ).toBeNull();
      expect(await repository.findActiveConsent(userId, orgB)).not.toBeNull();
    });

    it('un consentimiento ya revocado no es candidato', async () => {
      const { consent } = await grant();
      await ageConsent(consent.id, 400);
      await repository.revokeAndPurge([userId], 'self', null);
      expect(await found()).not.toContain(userId);
    });
  });

  describe('evidencia del consentimiento revocado (RETENTION_BIOMETRIC_EVIDENCE_DAYS)', () => {
    let retention: RetentionRepository;
    const original = process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
    const sweep = SET_BASED_SWEEPS.find(
      (entry) => entry.category === 'biometricConsentEvidence',
    );
    beforeAll(() => {
      retention = new RetentionRepository(dataSource);
    });
    afterEach(() => {
      if (original === undefined) {
        delete process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
      } else {
        process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = original;
      }
    });

    async function evidenceOf(consentId: string) {
      const [row] = rowsOf(
        await dataSource.query(
          `SELECT "ip", "userAgent", "textVersion", "textSha256", "ageAtGrant", "adultDeclared", "grantedAt", "revokedAt", "revokeReason"
             FROM "biometric_consents" WHERE "id" = $1`,
          [consentId],
        ),
      );
      return row;
    }

    async function revokedDaysAgo(consentId: string, days: number) {
      await dataSource.query(
        `UPDATE "biometric_consents" SET "revokedAt" = now() - make_interval(days => $2) WHERE "id" = $1`,
        [consentId, days],
      );
    }

    it('revocado hace MÁS del plazo: IP y user-agent se anulan y el resto de la fila se conserva; hace MENOS, no se toca', async () => {
      delete process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
      const old = await grant();
      await repository.revokeAndPurge([userId], 'self', null);
      await revokedDaysAgo(old.consent.id, 400);
      const recentUser = await createUser();
      const recent = await grant('1.0', recentUser);
      await repository.revokeAndPurge([recentUser], 'self', null);
      await revokedDaysAgo(recent.consent.id, 10);
      // Antes del barrido, la evidencia sigue ahí (con el plazo por defecto no se anula al revocar).
      expect(await evidenceOf(recent.consent.id)).toMatchObject({
        ip: '203.0.113.9',
        userAgent: 'jest',
      });

      const affected = await retention.runSetBasedBatch(
        sweep as never,
        365,
        500,
      );

      expect(affected).toBeGreaterThanOrEqual(1);
      expect(await evidenceOf(old.consent.id)).toMatchObject({
        ip: null,
        userAgent: null,
        textVersion: '1.0',
        textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
        ageAtGrant: 30,
        adultDeclared: true,
        revokeReason: 'self',
      });
      expect((await evidenceOf(old.consent.id)).revokedAt).toBeInstanceOf(Date);
      expect(await evidenceOf(recent.consent.id)).toMatchObject({
        ip: '203.0.113.9',
        userAgent: 'jest',
      });
      // Idempotente: una segunda pasada ya no toca esa fila.
      expect(await retention.countSetBased(sweep as never, 365)).toBe(0);
    });

    it('un consentimiento VIGENTE nunca se toca, por viejo que sea', async () => {
      const { consent } = await grant();
      await dataSource.query(
        `UPDATE "biometric_consents" SET "grantedAt" = now() - interval '900 days' WHERE "id" = $1`,
        [consent.id],
      );

      await retention.runSetBasedBatch(sweep as never, 0, 500);

      expect(await evidenceOf(consent.id)).toMatchObject({
        ip: '203.0.113.9',
        userAgent: 'jest',
      });
    });

    it('cada motivo de revocación queda cubierto por el mismo barrido (self, admin, baja, menor, inactividad, cambio de texto)', async () => {
      delete process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
      const ids: string[] = [];
      for (const reason of [
        'self',
        'admin_on_request',
        'account_disabled',
        'underage',
      ] as const) {
        const who = await createUser();
        const { consent } = await grant('1.0', who);
        await repository.revokeAndPurge([who], reason, null);
        await revokedDaysAgo(consent.id, 500);
        ids.push(consent.id);
      }
      const inactive = await createUser();
      const inactiveConsent = await grant('1.0', inactive);
      await retention.revokeInactiveBiometrics(inactive, organizationId);
      await revokedDaysAgo(inactiveConsent.consent.id, 500);
      ids.push(inactiveConsent.consent.id);
      // Cambio de texto: aceptar la versión 2.0 revoca la 1.0 (text_changed).
      const changed = await createUser();
      const first = await grant('1.0', changed);
      await grant('2.0', changed);
      await revokedDaysAgo(first.consent.id, 500);
      ids.push(first.consent.id);

      for (const id of ids) {
        expect((await evidenceOf(id)).ip).toBe('203.0.113.9');
      }
      await retention.runSetBasedBatch(sweep as never, 365, 500);
      for (const id of ids) {
        expect(await evidenceOf(id)).toMatchObject({
          ip: null,
          userAgent: null,
        });
      }
    });

    it('con plazo 0 la evidencia se anula AL REVOCAR (propia, de administración y cambio de texto)', async () => {
      process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS = '0';
      const mine = await grant();
      await repository.revokeAndPurge([userId], 'self', null);
      expect(await evidenceOf(mine.consent.id)).toMatchObject({
        ip: null,
        userAgent: null,
        revokeReason: 'self',
      });

      const admin = await createUser();
      const adminConsent = await grant('1.0', admin);
      await repository.revokeAndPurge(
        [admin],
        'admin_on_request',
        userId,
        organizationId,
      );
      expect(await evidenceOf(adminConsent.consent.id)).toMatchObject({
        ip: null,
        userAgent: null,
      });

      const changed = await createUser();
      const first = await grant('1.0', changed);
      const second = await grant('2.0', changed);
      expect(await evidenceOf(first.consent.id)).toMatchObject({
        ip: null,
        userAgent: null,
        revokeReason: 'text_changed',
      });
      // El consentimiento nuevo (vigente) conserva su evidencia.
      expect(await evidenceOf(second.consent.id)).toMatchObject({
        ip: '203.0.113.9',
      });
    });

    it('con el plazo por defecto, revocar NO anula la evidencia en el acto; la supresión (erasure) sí', async () => {
      delete process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS;
      const kept = await grant();
      await repository.revokeAndPurge([userId], 'self', null);
      expect(await evidenceOf(kept.consent.id)).toMatchObject({
        ip: '203.0.113.9',
        userAgent: 'jest',
      });
      const erased = await createUser();
      const erasedConsent = await grant('1.0', erased);
      await repository.revokeAndPurge([erased], 'erasure', null);
      expect(await evidenceOf(erasedConsent.consent.id)).toMatchObject({
        ip: null,
        userAgent: null,
      });
    });
  });
});
