import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../database/typeorm-options';
import { SET_BASED_SWEEPS, batchStatement } from '../privacy/retention-sql';
import { DataExportService } from '../privacy/data-export.service';
import { rowsOf } from '../privacy/sql-rows';
import { unitEmbedding } from '../test-utils/face-fixtures';
import {
  BIOMETRIC_CONSENT_TEXT_SHA256,
  BIOMETRIC_CONSENT_TEXT_VERSION,
} from './biometric-consent-version';
import { revokeAndPurgeBiometrics } from './biometric-purge';
import { BiometricsRepository } from './biometrics.repository';
import {
  FACE_SAME_PERSON_MIN_SIMILARITY,
  type FacePose,
} from './biometrics.constants';
import { FaceGalleryService, faceGalleryVersion } from './face-gallery.service';
import {
  FaceIdentificationRepository,
  type IncomingIdentity,
} from './face-identification.repository';
import { FaceReviewRepository } from './face-review.repository';
import { findDuplicatePairs } from './face-duplicates';
import type { ConfigService } from '@nestjs/config';

/**
 * Identificación en sombra contra un Postgres REAL. Se salta sin
 * `BIOMETRICS_IT_DB` (BD temporal con las migraciones aplicadas; nunca la de
 * desarrollo). Cubre lo que los dobles no pueden: la regla de "registrado"
 * en SQL, el defensa ante revocación, los vínculos puestos en NULL en la misma
 * transacción que la purga, el CASCADE al borrar el paso, el barrido de
 * retención y que la consulta de revisión sea una sola.
 */
const databaseName = process.env.BIOMETRICS_IT_DB;
const suite = databaseName ? describe : describe.skip;
const MODEL = 'face-model-it';

suite('Identificación facial en sombra (Postgres real)', () => {
  let dataSource: DataSource;
  let biometrics: BiometricsRepository;
  let identifications: FaceIdentificationRepository;
  let review: FaceReviewRepository;
  let gallery: FaceGalleryService;
  let organizationId: string;
  let cameraId: string;

  const config = (enabled: string) =>
    ({ get: () => enabled }) as unknown as ConfigService;

  beforeAll(async () => {
    dataSource = new DataSource(
      buildTypeOrmOptions(
        readerFromEnv({ ...process.env, DB_NAME: databaseName }),
      ),
    );
    await dataSource.initialize();
    biometrics = new BiometricsRepository(dataSource);
    identifications = new FaceIdentificationRepository(dataSource);
    review = new FaceReviewRepository(dataSource);
    gallery = new FaceGalleryService(config('true'), biometrics);
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  async function createOrganization(): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Condominio', $2, now())`,
      [id, `org-${id}`],
    );
    return id;
  }

  async function createUser(org: string = organizationId, name = 'Persona') {
    const [row] = rowsOf(
      await dataSource.query(
        `INSERT INTO "user" ("name", "email", "age") VALUES ($1, $2, 30) RETURNING "id"`,
        [name, `shadow-${randomUUID()}@test.cl`],
      ),
    );
    const id = String(row.id);
    await dataSource.query(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, 'member', now())`,
      [randomUUID(), org, id],
    );
    return id;
  }

  async function createCamera(): Promise<string> {
    const [row] = rowsOf(
      await dataSource.query(
        `INSERT INTO "camera" ("name", "organizationId", "guardianFaceMode") VALUES ('Acceso', $1, 'shadow') RETURNING "id"`,
        [organizationId],
      ),
    );
    return String(row.id);
  }

  async function createPassage(
    crossedAt: Date = new Date(),
    org: string = organizationId,
  ): Promise<string> {
    const [row] = rowsOf(
      await dataSource.query(
        `INSERT INTO "pedestrian_passages" ("organizationId", "cameraId", "direction", "crossedAt")
         VALUES ($1, $2, 'entry', $3) RETURNING "id"`,
        [org, cameraId, crossedAt],
      ),
    );
    return String(row.id);
  }

  const grant = (
    user: string,
    org: string = organizationId,
    version = BIOMETRIC_CONSENT_TEXT_VERSION,
  ) =>
    biometrics.grantConsent({
      userId: user,
      organizationId: org,
      textVersion: version,
      textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
      adultDeclared: true,
      ageAtGrant: 30,
      ip: null,
      userAgent: null,
    });

  const pose = (
    user: string,
    which: FacePose,
    seed = 1,
    model = MODEL,
    org: string = organizationId,
  ) =>
    biometrics.storeEnrollment({
      organizationId: org,
      userId: user,
      pose: which,
      embedding: unitEmbedding(seed),
      model,
      photoKey: `users/${user}/face/${randomUUID()}.jpg`,
      quality: 0.9,
      source: 'selfie',
      currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      minSimilarity: FACE_SAME_PERSON_MIN_SIMILARITY,
    });

  /** Persona registrada: consentimiento vigente + front, left y right (>= 3 poses). */
  async function enrolledPerson(
    seed = 1,
    org: string = organizationId,
    model = MODEL,
    name = 'Persona',
  ): Promise<string> {
    const user = await createUser(org, name);
    await grant(user, org);
    for (const which of ['front', 'left', 'right'] as const) {
      await pose(user, which, seed, model, org);
    }
    return user;
  }

  const incoming = (
    userId: string | null,
    overrides: Partial<IncomingIdentity> = {},
  ): IncomingIdentity => ({
    userId,
    score: 0.6,
    margin: 0.2,
    votes: 5,
    frames: 7,
    reason: userId ? 'identified' : 'low_score',
    model: MODEL,
    galleryVersion: 'v',
    threshold: 0.4,
    minMargin: 0.05,
    ...overrides,
  });

  const record = (
    passageId: string,
    identity: IncomingIdentity,
    org: string = organizationId,
  ) =>
    identifications.record(
      org,
      passageId,
      cameraId,
      identity,
      BIOMETRIC_CONSENT_TEXT_VERSION,
    );

  const storedRow = async (passageId: string) =>
    rowsOf(
      await dataSource.query(
        `SELECT * FROM "face_identifications" WHERE "passageId" = $1`,
        [passageId],
      ),
    )[0];

  beforeEach(async () => {
    organizationId = await createOrganization();
    cameraId = await createCamera();
  });

  describe('galería del worker', () => {
    it('solo entrega personas registradas por completo y vigentes, con sus poses del modelo pedido', async () => {
      const complete = await enrolledPerson(1);
      // Solo 2 poses: no está registrada.
      const partial = await createUser();
      await grant(partial);
      await pose(partial, 'front', 2);
      await pose(partial, 'left', 2);
      // Sin consentimiento vigente (revocó).
      const revoked = await enrolledPerson(3);
      await biometrics.revokeAndPurge([revoked], 'self', null, organizationId);
      // Con 3 poses de OTRO modelo.
      await enrolledPerson(4, organizationId, 'otro-modelo');

      const result = await gallery.getGallery(organizationId, MODEL);

      expect('people' in result).toBe(true);
      if (!('people' in result)) return;
      expect(result.people.map((p) => p.userId)).toEqual([complete]);
      expect(result.people[0].vectors).toHaveLength(3);
      for (const vector of result.people[0].vectors) {
        expect(Buffer.from(vector, 'base64')).toHaveLength(2048);
      }
      expect(result.version).toMatch(/^[0-9a-f]{64}$/);
      expect(result.model).toBe(MODEL);
    });

    it('una versión de texto distinta deja a la persona fuera (consentimiento no actual)', async () => {
      const person = await enrolledPerson(1);
      await dataSource.query(
        `UPDATE "biometric_consents" SET "textVersion" = '0.9' WHERE "userId" = $1`,
        [person],
      );

      const result = await gallery.getGallery(organizationId, MODEL);

      expect(result).toMatchObject({ people: [] });
    });

    it('no mezcla condominios', async () => {
      const mine = await enrolledPerson(1);
      const otherOrg = await createOrganization();
      await enrolledPerson(2, otherOrg);

      const result = await gallery.getGallery(organizationId, MODEL);

      expect(result).toMatchObject({ people: [{ userId: mine }] });
    });

    it('una cuenta deshabilitada o anonimizada no entra', async () => {
      const disabled = await enrolledPerson(1);
      const anonymized = await enrolledPerson(2);
      await dataSource.query(
        `UPDATE "user" SET "deletedAt" = now() WHERE "id" = $1`,
        [disabled],
      );
      await dataSource.query(
        `UPDATE "user" SET "anonymizedAt" = now() WHERE "id" = $1`,
        [anonymized],
      );

      const result = await gallery.getGallery(organizationId, MODEL);

      expect(result).toMatchObject({ people: [] });
    });

    it('la versión cambia ante un alta, una baja y una revocación, y con la vigente responde unchanged', async () => {
      const first = await enrolledPerson(1);
      const v1 = (await gallery.getGallery(organizationId, MODEL)).version;
      expect(await gallery.getGallery(organizationId, MODEL, v1)).toEqual({
        version: v1,
        model: MODEL,
        unchanged: true,
      });

      const second = await enrolledPerson(2);
      const v2 = (await gallery.getGallery(organizationId, MODEL)).version;
      expect(v2).not.toBe(v1);

      // Baja de una pose (la persona deja de estar registrada: < 3 poses).
      const [pick] = rowsOf(
        await dataSource.query(
          `SELECT "id" FROM "face_enrollments" WHERE "userId" = $1 AND "pose" = 'left'`,
          [second],
        ),
      );
      await biometrics.deleteEnrollment(
        String(pick.id),
        second,
        organizationId,
      );
      const v3 = (await gallery.getGallery(organizationId, MODEL)).version;
      expect(v3).not.toBe(v2);

      await biometrics.revokeAndPurge([first], 'self', null, organizationId);
      const v4 = (await gallery.getGallery(organizationId, MODEL)).version;
      expect(v4).not.toBe(v3);
      expect(v4).toBe(
        faceGalleryVersion(
          organizationId,
          MODEL,
          BIOMETRIC_CONSENT_TEXT_VERSION,
          [],
        ),
      );
    });

    it('sin ninguna cámara en shadow: vacía (con su versión); al encender la primera se entrega', async () => {
      const person = await enrolledPerson(1);
      await dataSource.query(
        `UPDATE "camera" SET "guardianFaceMode" = 'bestshot' WHERE "organizationId" = $1`,
        [organizationId],
      );

      const off = await gallery.getGallery(organizationId, MODEL);

      expect(off).toMatchObject({ people: [] });
      expect(off.version).toBe(
        faceGalleryVersion(
          organizationId,
          MODEL,
          BIOMETRIC_CONSENT_TEXT_VERSION,
          [],
        ),
      );
      // Con la versión vacía vigente el worker recibe unchanged...
      expect(
        await gallery.getGallery(organizationId, MODEL, off.version),
      ).toMatchObject({ unchanged: true });

      await dataSource.query(
        `UPDATE "camera" SET "guardianFaceMode" = 'shadow' WHERE "organizationId" = $1`,
        [organizationId],
      );
      // ...y al encenderse la primera cámara la versión cambia y baja a la persona.
      const on = await gallery.getGallery(organizationId, MODEL, off.version);
      expect('people' in on && on.people.map((p) => p.userId)).toEqual([
        person,
      ]);
    });

    it('una cámara en shadow de OTRO condominio no cuenta', async () => {
      await enrolledPerson(1);
      await dataSource.query(
        `UPDATE "camera" SET "guardianFaceMode" = 'off' WHERE "organizationId" = $1`,
        [organizationId],
      );
      const otherOrg = await createOrganization();
      await dataSource.query(
        `INSERT INTO "camera" ("name", "organizationId", "guardianFaceMode") VALUES ('Otra', $1, 'shadow')`,
        [otherOrg],
      );

      expect(await gallery.getGallery(organizationId, MODEL)).toMatchObject({
        people: [],
      });
    });

    it('con el interruptor apagado: vacía', async () => {
      await enrolledPerson(1);
      const off = new FaceGalleryService(config('false'), biometrics);

      expect(await off.getGallery(organizationId, MODEL)).toMatchObject({
        people: [],
      });
    });
  });

  describe('guardar la identidad de un paso', () => {
    it('guarda al identificado registrado y TODOS los números', async () => {
      const person = await enrolledPerson(1);
      const passage = await createPassage();

      expect(await record(passage, incoming(person))).toBe(true);
      expect(await storedRow(passage)).toMatchObject({
        organizationId,
        cameraId,
        matchedUserId: person,
        score: 0.6,
        margin: 0.2,
        votes: 5,
        frames: 7,
        reason: 'identified',
        model: MODEL,
        galleryVersion: 'v',
        threshold: 0.4,
        minMargin: 0.05,
        reviewOutcome: null,
      });
    });

    it('un no identificado guarda los números y NINGUNA persona (la tabla no tiene columna de candidato)', async () => {
      const passage = await createPassage();

      await record(
        passage,
        incoming(null, { score: 0.31, reason: 'low_score' }),
      );

      const row = await storedRow(passage);
      expect(row).toMatchObject({
        matchedUserId: null,
        score: 0.31,
        reason: 'low_score',
      });
      expect(Object.keys(row)).not.toContain('candidateUserId');
    });

    it('defensa ante revocación: si el identificado ya no está registrado NO se inserta ninguna fila', async () => {
      const person = await enrolledPerson(1);
      await biometrics.revokeAndPurge([person], 'self', null, organizationId);
      const passage = await createPassage();

      expect(await record(passage, incoming(person))).toBe(false);

      expect(await storedRow(passage)).toBeUndefined();
    });

    it('un identificado de OTRO condominio no deja ninguna fila', async () => {
      const otherOrg = await createOrganization();
      const stranger = await enrolledPerson(1, otherOrg);
      const passage = await createPassage();

      expect(await record(passage, incoming(stranger))).toBe(false);

      expect(await storedRow(passage)).toBeUndefined();
    });

    it('es idempotente por paso (una sola fila)', async () => {
      const person = await enrolledPerson(1);
      const passage = await createPassage();

      await record(passage, incoming(person));
      await record(passage, incoming(person, { score: 0.9 }));

      const rows = rowsOf(
        await dataSource.query(
          `SELECT "score" FROM "face_identifications" WHERE "passageId" = $1`,
          [passage],
        ),
      );
      expect(rows).toEqual([{ score: 0.6 }]);
    });

    it('sin el paso no hay identidad (FK) y borrar el paso borra la identidad (CASCADE)', async () => {
      await expect(record(randomUUID(), incoming(null))).rejects.toMatchObject({
        driverError: expect.objectContaining({ code: '23503' }) as unknown,
      });
      const passage = await createPassage();
      await record(passage, incoming(null));

      await dataSource.query(
        `DELETE FROM "pedestrian_passages" WHERE "id" = $1`,
        [passage],
      );

      expect(await storedRow(passage)).toBeUndefined();
    });
  });

  describe('privacidad: revocar BORRA los resultados en la misma transacción', () => {
    async function identifiedAndConfirmed(person: string, reviewer: string) {
      const passage = await createPassage();
      await record(passage, incoming(person));
      await review.saveReview(
        organizationId,
        passage,
        'confirmed',
        person,
        reviewer,
      );
      return passage;
    }

    it.each([
      'self',
      'admin_on_request',
      'account_disabled',
      'erasure',
      'underage',
      'inactive',
    ] as const)(
      'revocar (%s) BORRA las filas donde la persona fue identificada o confirmada',
      async (reason) => {
        const person = await enrolledPerson(1);
        const reviewer = await createUser();
        const passage = await identifiedAndConfirmed(person, reviewer);

        await biometrics.revokeAndPurge([person], reason, null);

        expect(await storedRow(passage)).toBeUndefined();
      },
    );

    it('borra también la fila donde solo fue CONFIRMADA por el revisor (no identificada) y deja las de otras personas', async () => {
      const person = await enrolledPerson(1);
      const other = await enrolledPerson(2);
      const reviewer = await createUser();
      const missed = await createPassage();
      await record(missed, incoming(null, { score: 0.3 }));
      await review.saveReview(
        organizationId,
        missed,
        'confirmed',
        person,
        reviewer,
      );
      const others = await createPassage();
      await record(others, incoming(other));

      await biometrics.revokeAndPurge([person], 'self', null, organizationId);

      expect(await storedRow(missed)).toBeUndefined();
      expect(await storedRow(others)).toMatchObject({ matchedUserId: other });
    });

    it('una revocación que falla a medias NO borra las filas (misma transacción)', async () => {
      const person = await enrolledPerson(1);
      const reviewer = await createUser();
      const passage = await identifiedAndConfirmed(person, reviewer);

      await expect(
        dataSource.transaction(async (manager) => {
          await revokeAndPurgeBiometrics(
            (sql, params) => manager.query(sql, params),
            [person],
            'self',
            null,
          );
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');

      expect(await storedRow(passage)).toMatchObject({
        matchedUserId: person,
        confirmedUserId: person,
      });
    });

    it('revocar en un condominio no toca las filas del mismo usuario en otro', async () => {
      const person = await enrolledPerson(1);
      const otherOrg = await createOrganization();
      const [otherCamera] = rowsOf(
        await dataSource.query(
          `INSERT INTO "camera" ("name", "organizationId") VALUES ('Otra', $1) RETURNING "id"`,
          [otherOrg],
        ),
      );
      const [otherPassage] = rowsOf(
        await dataSource.query(
          `INSERT INTO "pedestrian_passages" ("organizationId", "cameraId", "direction", "crossedAt") VALUES ($1, $2, 'entry', now()) RETURNING "id"`,
          [otherOrg, otherCamera.id],
        ),
      );
      await dataSource.query(
        `INSERT INTO "face_identifications" ("organizationId", "passageId", "cameraId", "matchedUserId", "votes", "frames", "reason", "model", "galleryVersion", "threshold", "minMargin")
         VALUES ($1, $2, $3, $4, 1, 1, 'identified', 'm', 'v', 0.4, 0.05)`,
        [otherOrg, otherPassage.id, otherCamera.id, person],
      );
      const mine = await createPassage();
      await record(mine, incoming(person));

      await biometrics.revokeAndPurge([person], 'self', null, organizationId);

      expect(await storedRow(mine)).toBeUndefined();
      expect(await storedRow(String(otherPassage.id))).toMatchObject({
        matchedUserId: person,
      });
    });

    it('anonimizar (erasure) suelta a quien revisó; otro motivo no', async () => {
      const person = await enrolledPerson(1);
      const reviewer = await createUser();
      const passage = await identifiedAndConfirmed(person, reviewer);

      await biometrics.revokeAndPurge([reviewer], 'account_disabled', null);
      expect(await storedRow(passage)).toMatchObject({
        reviewedById: reviewer,
      });

      await biometrics.revokeAndPurge([reviewer], 'erasure', null);
      expect(await storedRow(passage)).toMatchObject({ reviewedById: null });
    });

    it('borrar la cuenta (FK SET NULL) también suelta los vínculos', async () => {
      const person = await enrolledPerson(1);
      const reviewer = await createUser();
      const passage = await identifiedAndConfirmed(person, reviewer);
      await dataSource.query(`DELETE FROM "user" WHERE "id" = $1`, [reviewer]);

      expect(await storedRow(passage)).toMatchObject({ reviewedById: null });
    });

    it('la exportación de datos lista solo los cruces propios (fecha, cámara, resultado) y nada de terceros', async () => {
      const person = await enrolledPerson(1);
      const other = await enrolledPerson(2);
      const mine = await createPassage();
      await record(mine, incoming(person));
      const theirs = await createPassage();
      await record(theirs, incoming(other, { score: 0.99 }));
      const nobody = await createPassage();
      await record(nobody, incoming(null, { score: 0.5 }));

      const exporter = new DataExportService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        dataSource,
      );
      const exported = await (
        exporter as unknown as {
          findBiometrics(id: string): Promise<{
            faceIdentifications: Array<Record<string, unknown>>;
          }>;
        }
      ).findBiometrics(person);

      expect(exported.faceIdentifications).toEqual([
        {
          crossedAt: expect.any(String) as unknown,
          cameraName: 'Acceso',
          identifiedBySystem: true,
          confirmedByAdministrator: false,
        },
      ]);
      expect(JSON.stringify(exported)).not.toContain(other);
      expect(JSON.stringify(exported)).not.toContain('0.99');
    });
  });

  describe('retención', () => {
    const sweep = SET_BASED_SWEEPS.find(
      (s) => s.category === 'faceIdentifications',
    );

    it('borra las filas con más de RETENTION_IMAGES_DAYS (días del plazo) y deja las recientes', async () => {
      expect(sweep).toBeDefined();
      if (!sweep) return;
      const old = await createPassage();
      const fresh = await createPassage();
      await record(old, incoming(null));
      await record(fresh, incoming(null));
      await dataSource.query(
        `UPDATE "face_identifications" SET "createdAt" = now() - interval '40 days' WHERE "passageId" = $1`,
        [old],
      );

      const statement = batchStatement(sweep, 30, 100);
      const [result] = rowsOf(
        await dataSource.query(statement.sql, [...statement.params]),
      );
      expect(result.affected).toBe(1);

      expect(await storedRow(old)).toBeUndefined();
      expect(await storedRow(fresh)).toBeDefined();
    });
  });

  describe('revisión', () => {
    it('lista con una sola consulta por página (más el total), sin N+1, con los nombres unidos', async () => {
      const person = await enrolledPerson(1, organizationId, MODEL, 'Ana');
      const reviewer = await createUser(organizationId, 'Revisor');
      for (let i = 0; i < 8; i += 1) {
        const passage = await createPassage(new Date(Date.now() - i * 1000));
        await record(passage, incoming(i % 2 === 0 ? person : null));
      }
      const first = rowsOf(
        await dataSource.query(
          `SELECT "passageId" FROM "face_identifications" WHERE "organizationId" = $1 LIMIT 1`,
          [organizationId],
        ),
      );
      await review.saveReview(
        organizationId,
        String(first[0].passageId),
        'unknown',
        null,
        reviewer,
      );

      const spy = jest.spyOn(dataSource, 'query');
      const page = await review.listReviewRows(organizationId, {}, 25, 0);
      const calls = spy.mock.calls.length;
      spy.mockRestore();

      expect(page.total).toBe(8);
      expect(page.rows).toHaveLength(8);
      expect(calls).toBe(2);
      expect(page.rows.find((r) => r.matched)?.matched?.name).toBe('Ana');
      expect(page.rows.find((r) => r.reviewedBy)?.reviewedBy?.name).toBe(
        'Revisor',
      );
      // Del más nuevo al más antiguo.
      const times = page.rows.map((r) => r.crossedAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('filtra por revisado, motivo y rango, y nunca cruza condominios', async () => {
      const person = await enrolledPerson(1);
      const a = await createPassage();
      const b = await createPassage();
      await record(a, incoming(person));
      await record(b, incoming(null));
      const otherOrg = await createOrganization();
      expect((await review.listReviewRows(otherOrg, {}, 25, 0)).total).toBe(0);

      expect(
        (
          await review.listReviewRows(
            organizationId,
            { reason: 'identified' },
            25,
            0,
          )
        ).total,
      ).toBe(1);
      expect(
        (await review.listReviewRows(organizationId, { reviewed: true }, 25, 0))
          .total,
      ).toBe(0);
      expect(
        (
          await review.listReviewRows(
            organizationId,
            { reviewed: false },
            25,
            0,
          )
        ).total,
      ).toBe(2);
      expect(
        (
          await review.listReviewRows(
            organizationId,
            { from: new Date(Date.now() + 3_600_000) },
            25,
            0,
          )
        ).total,
      ).toBe(0);
    });

    it('guardar la revisión es idempotente y corregible; otro condominio recibe null', async () => {
      const person = await enrolledPerson(1);
      const reviewer = await createUser();
      const passage = await createPassage();
      await record(passage, incoming(person));

      const first = await review.saveReview(
        organizationId,
        passage,
        'confirmed',
        person,
        reviewer,
      );
      const again = await review.saveReview(
        organizationId,
        passage,
        'confirmed',
        person,
        reviewer,
      );
      const corrected = await review.saveReview(
        organizationId,
        passage,
        'unknown',
        null,
        reviewer,
      );
      const foreign = await review.saveReview(
        await createOrganization(),
        passage,
        'unknown',
        null,
        reviewer,
      );

      expect(first).toMatchObject({
        changed: true,
        previous: { reviewOutcome: null },
      });
      expect(again).toMatchObject({ changed: false });
      expect(corrected).toMatchObject({
        changed: true,
        previous: { reviewOutcome: 'confirmed' },
      });
      expect(foreign).toBeNull();
      expect(await storedRow(passage)).toMatchObject({
        reviewOutcome: 'unknown',
        confirmedUserId: null,
      });
    });

    it('isRegisteredForPassage: registrada sí; residente sin registro, de otro condominio, deshabilitada o paso inexistente no', async () => {
      const registered = await enrolledPerson(1);
      const residentOnly = await createUser();
      const otherOrg = await createOrganization();
      const stranger = await enrolledPerson(2, otherOrg);
      const disabled = await enrolledPerson(3);
      await dataSource.query(
        `UPDATE "user" SET "deletedAt" = now() WHERE "id" = $1`,
        [disabled],
      );
      const passage = await createPassage();
      await record(passage, incoming(null));
      const check = (user: string, id = passage) =>
        review.isRegisteredForPassage(organizationId, id, user);

      expect(await check(registered)).toBe(true);
      expect(await check(residentOnly)).toBe(false);
      expect(await check(stranger)).toBe(false);
      expect(await check(disabled)).toBe(false);
      expect(await check(registered, randomUUID())).toBeNull();
    });

    it('isRegisteredForPassage usa el MODELO de la identificación (poses de otro modelo no cuentan)', async () => {
      const otherModelPerson = await enrolledPerson(
        4,
        organizationId,
        'otro-modelo',
      );
      const passage = await createPassage();
      await record(passage, incoming(null));

      expect(
        await review.isRegisteredForPassage(
          organizationId,
          passage,
          otherModelPerson,
        ),
      ).toBe(false);
    });

    it('isRegisteredForPassage: un consentimiento de otra versión del texto deja de ser registrado', async () => {
      const person = await enrolledPerson(5);
      const passage = await createPassage();
      await record(passage, incoming(null));
      await dataSource.query(
        `UPDATE "biometric_consents" SET "textVersion" = '0.9' WHERE "userId" = $1`,
        [person],
      );

      expect(
        await review.isRegisteredForPassage(organizationId, passage, person),
      ).toBe(false);
    });

    it('métricas: carga solo revisados con los totales del rango', async () => {
      const person = await enrolledPerson(1);
      const reviewer = await createUser();
      const a = await createPassage();
      const b = await createPassage();
      await record(a, incoming(person));
      await record(b, incoming(null));
      await review.saveReview(organizationId, a, 'confirmed', person, reviewer);

      const input = await review.loadMetricsInput(
        organizationId,
        undefined,
        undefined,
      );

      // Revisada sin pedir la propuesta: cuenta como a ciegas.
      expect(input.totals).toEqual({
        identifications: 2,
        reviewed: 1,
        blindReviewed: 1,
      });
      expect(input.rows).toHaveLength(1);
      expect(input.rows[0]).toMatchObject({
        reviewOutcome: 'confirmed',
        matchedUserId: person,
        confirmedUserId: person,
        score: 0.6,
      });
      expect(input.truncated).toBe(false);
    });

    it('duplicados: dos cuentas con el mismo rostro aparecen; la distinta no; vectores de otro condominio no', async () => {
      const x = await enrolledPerson(7, organizationId, MODEL, 'X');
      const y = await enrolledPerson(7, organizationId, MODEL, 'Y');
      await enrolledPerson(60, organizationId, MODEL, 'Z');
      const otherOrg = await createOrganization();
      await enrolledPerson(7, otherOrg, MODEL, 'W');

      const vectors = await review.loadFrontVectors(organizationId);
      const result = await findDuplicatePairs(vectors, 0.55);

      expect(vectors).toHaveLength(3);
      expect(result.items).toHaveLength(1);
      expect([result.items[0].a.id, result.items[0].b.id].sort()).toEqual(
        [x, y].sort(),
      );
    });

    it('duplicados: usa la regla de registrado (poses incompletas o consentimiento de otra versión quedan fuera)', async () => {
      await enrolledPerson(7);
      const partial = await createUser();
      await grant(partial);
      await pose(partial, 'front', 7);
      const stale = await enrolledPerson(7);
      await dataSource.query(
        `UPDATE "biometric_consents" SET "textVersion" = '0.9' WHERE "userId" = $1`,
        [stale],
      );

      const vectors = await review.loadFrontVectors(organizationId);

      expect(vectors).toHaveLength(1);
    });

    it('duplicados: cada cuenta trae su casa y familia del condominio (null sin hogar)', async () => {
      const x = await enrolledPerson(7, organizationId, MODEL, 'X');
      await enrolledPerson(7, organizationId, MODEL, 'Y');
      const unitId = randomUUID();
      const familyId = randomUUID();
      await dataSource.query(
        `INSERT INTO "units" ("id", "organizationId", "number", "identifier") VALUES ($1, $2, '12', 'Casa 12')`,
        [unitId, organizationId],
      );
      await dataSource.query(
        `INSERT INTO "families" ("id", "organizationId", "name", "unit_id") VALUES ($1, $2, 'Familia Soto', $3)`,
        [familyId, organizationId, unitId],
      );
      await dataSource.query(
        `UPDATE "user" SET "familyId" = $1 WHERE "id" = $2`,
        [familyId, x],
      );

      const result = await findDuplicatePairs(
        await review.loadFrontVectors(organizationId),
        0.55,
      );

      const people = [result.items[0].a, result.items[0].b];
      expect(people.find((p) => p.id === x)).toMatchObject({
        unit: { id: unitId, identifier: 'Casa 12' },
        family: { id: familyId, name: 'Familia Soto' },
      });
      expect(people.find((p) => p.id !== x)).toMatchObject({
        unit: null,
        family: null,
      });
    });

    it('countPending: pasos sin revisar del condominio, sin filtros', async () => {
      const reviewer = await createUser();
      const a = await createPassage();
      const b = await createPassage();
      await createPassage(new Date(), await createOrganization());
      await record(a, incoming(null));
      await record(b, incoming(null));
      expect(await review.countPending(organizationId)).toBe(2);

      await review.saveReview(organizationId, a, 'unknown', null, reviewer);

      expect(await review.countPending(organizationId)).toBe(1);
    });

    it('filtra por cameraId', async () => {
      const otherCamera = String(
        rowsOf(
          await dataSource.query(
            `INSERT INTO "camera" ("name", "organizationId", "guardianFaceMode") VALUES ('Otra', $1, 'shadow') RETURNING "id"`,
            [organizationId],
          ),
        )[0].id,
      );
      const a = await createPassage();
      await record(a, incoming(null));
      const [other] = rowsOf(
        await dataSource.query(
          `INSERT INTO "pedestrian_passages" ("organizationId", "cameraId", "direction", "crossedAt") VALUES ($1, $2, 'entry', now()) RETURNING "id"`,
          [organizationId, otherCamera],
        ),
      );
      await identifications.record(
        organizationId,
        String(other.id),
        otherCamera,
        incoming(null),
        BIOMETRIC_CONSENT_TEXT_VERSION,
      );

      const page = await review.listReviewRows(
        organizationId,
        { cameraId: otherCamera },
        25,
        0,
      );

      expect(page.total).toBe(1);
      expect(page.rows[0].passageId).toBe(String(other.id));
    });
  });

  describe('revisión a ciegas', () => {
    it('readProposal marca proposalSeenAt UNA vez, es idempotente y no marca tras revisar; otro condominio: null', async () => {
      const reviewer = await createUser();
      const person = await enrolledPerson(1);
      const passage = await createPassage();
      await record(passage, incoming(person));

      const first = await review.readProposal(organizationId, passage);
      const second = await review.readProposal(organizationId, passage);
      const foreign = await review.readProposal(
        await createOrganization(),
        passage,
      );

      expect(first?.proposalSeenAt).toBeInstanceOf(Date);
      expect(second?.proposalSeenAt?.getTime()).toBe(
        first?.proposalSeenAt?.getTime(),
      );
      expect(first?.matched?.id).toBe(person);
      expect(foreign).toBeNull();

      // Ya revisado: no se marca nada en un paso que nunca se vio.
      const unseen = await createPassage();
      await record(unseen, incoming(null));
      await review.saveReview(
        organizationId,
        unseen,
        'unknown',
        null,
        reviewer,
      );
      const afterReview = await review.readProposal(organizationId, unseen);
      expect(afterReview?.proposalSeenAt).toBeNull();
      expect((await storedRow(unseen)).proposalSeenAt).toBeNull();
    });

    it('proposalSeen: primera revisión = si se vio; corregir = true; repetir la misma no cambia; listado lo expone', async () => {
      const reviewer = await createUser();
      const seen = await createPassage();
      const blind = await createPassage();
      await record(seen, incoming(null));
      await record(blind, incoming(null));
      await review.readProposal(organizationId, seen);

      await review.saveReview(organizationId, seen, 'unknown', null, reviewer);
      await review.saveReview(organizationId, blind, 'unknown', null, reviewer);
      // Repetir lo mismo del mismo revisor: no es una corrección.
      await review.saveReview(organizationId, blind, 'unknown', null, reviewer);

      expect((await storedRow(seen)).proposalSeen).toBe(true);
      expect((await storedRow(blind)).proposalSeen).toBe(false);

      await review.saveReview(
        organizationId,
        blind,
        'unusable',
        null,
        reviewer,
      );
      expect((await storedRow(blind)).proposalSeen).toBe(true);

      const { rows } = await review.listReviewRows(
        organizationId,
        { passageId: seen },
        1,
        0,
      );
      expect(rows[0]).toMatchObject({ proposalSeen: true });
    });

    it('métricas blind: cuentan solo proposalSeen = false; lo revisado antes de la migración (NULL) no es a ciegas', async () => {
      const reviewer = await createUser();
      const blind = await createPassage();
      const seen = await createPassage();
      const legacy = await createPassage();
      await record(blind, incoming(null));
      await record(seen, incoming(null));
      await record(legacy, incoming(null));
      await review.readProposal(organizationId, seen);
      await review.saveReview(organizationId, blind, 'unknown', null, reviewer);
      await review.saveReview(organizationId, seen, 'unknown', null, reviewer);
      await dataSource.query(
        `UPDATE "face_identifications" SET "reviewOutcome" = 'unknown', "reviewedById" = $2, "reviewedAt" = now(), "proposalSeen" = NULL WHERE "passageId" = $1`,
        [legacy, reviewer],
      );

      const all = await review.loadMetricsInput(
        organizationId,
        undefined,
        undefined,
      );
      const onlyBlind = await review.loadMetricsInput(
        organizationId,
        undefined,
        undefined,
        true,
      );

      expect(all.rows).toHaveLength(3);
      expect(all.totals).toEqual({
        identifications: 3,
        reviewed: 3,
        blindReviewed: 1,
      });
      expect(onlyBlind.rows).toHaveLength(1);
      expect(onlyBlind.totals.blindReviewed).toBe(1);
    });
  });

  describe('búsqueda de personas para confirmar', () => {
    async function household(user: string, identifier: string, family: string) {
      const unitId = randomUUID();
      const familyId = randomUUID();
      await dataSource.query(
        `INSERT INTO "units" ("id", "organizationId", "number", "identifier") VALUES ($1, $2, $3, $3)`,
        [unitId, organizationId, identifier],
      );
      await dataSource.query(
        `INSERT INTO "families" ("id", "organizationId", "name", "unit_id") VALUES ($1, $2, $3, $4)`,
        [familyId, organizationId, family, unitId],
      );
      await dataSource.query(
        `UPDATE "user" SET "familyId" = $1 WHERE "id" = $2`,
        [familyId, user],
      );
      return { unitId, familyId };
    }

    it('solo personas registradas del condominio; sin tildes ni mayúsculas; con casa y familia', async () => {
      const maria = await enrolledPerson(
        1,
        organizationId,
        MODEL,
        'María Núñez',
      );
      const { unitId, familyId } = await household(
        maria,
        'Casa 5',
        'Familia Núñez',
      );
      await enrolledPerson(2, await createOrganization(), MODEL, 'María Ajena');
      const sinRegistro = await createUser(
        organizationId,
        'María Sin Registro',
      );
      const parcial = await createUser(organizationId, 'María Parcial');
      await grant(parcial);
      await pose(parcial, 'front', 3);

      const byName = await review.searchConfirmablePeople(
        organizationId,
        'MARIA nunez',
        10,
      );
      const byUnit = await review.searchConfirmablePeople(
        organizationId,
        'casa 5',
        10,
      );
      const broad = await review.searchConfirmablePeople(
        organizationId,
        'mar',
        10,
      );

      expect(byName).toEqual([
        {
          userId: maria,
          name: 'María Núñez',
          unit: { id: unitId, identifier: 'Casa 5' },
          family: { id: familyId, name: 'Familia Núñez' },
        },
      ]);
      expect(byUnit.map((p) => p.userId)).toEqual([maria]);
      expect(broad.map((p) => p.userId)).toEqual([maria]);
      expect(broad.map((p) => p.userId)).not.toContain(sinRegistro);
    });

    it('una persona registrada con CUALQUIER modelo aparece; el consentimiento de otra versión del texto no', async () => {
      const otherModel = await enrolledPerson(
        1,
        organizationId,
        'otro-modelo',
        'Luis Otro',
      );
      const stale = await enrolledPerson(
        2,
        organizationId,
        MODEL,
        'Luis Viejo',
      );
      await dataSource.query(
        `UPDATE "biometric_consents" SET "textVersion" = '0.9' WHERE "userId" = $1`,
        [stale],
      );

      const found = await review.searchConfirmablePeople(
        organizationId,
        'luis',
        10,
      );

      expect(found.map((p) => p.userId)).toEqual([otherModel]);
    });

    it('los comodines % _ \\ del término son literales', async () => {
      await enrolledPerson(1, organizationId, MODEL, 'Ana 100% Real');
      await enrolledPerson(2, organizationId, MODEL, 'Ana Xyz');

      expect(
        (await review.searchConfirmablePeople(organizationId, '%', 10)).map(
          (p) => p.name,
        ),
      ).toEqual(['Ana 100% Real']);
      expect(
        await review.searchConfirmablePeople(organizationId, '_na', 10),
      ).toEqual([]);
      expect(
        await review.searchConfirmablePeople(organizationId, 'a\\', 10),
      ).toEqual([]);
    });

    it('orden estable por nombre y respeta el límite', async () => {
      await enrolledPerson(1, organizationId, MODEL, 'Zoe Pruebas');
      await enrolledPerson(2, organizationId, MODEL, 'Ana Pruebas');
      await enrolledPerson(3, organizationId, MODEL, 'Mia Pruebas');

      const all = await review.searchConfirmablePeople(
        organizationId,
        'pruebas',
        10,
      );
      const two = await review.searchConfirmablePeople(
        organizationId,
        'pruebas',
        2,
      );

      expect(all.map((p) => p.name)).toEqual([
        'Ana Pruebas',
        'Mia Pruebas',
        'Zoe Pruebas',
      ]);
      expect(two.map((p) => p.name)).toEqual(['Ana Pruebas', 'Mia Pruebas']);
    });
  });

  describe('último umbral usado y casa de la persona confirmada', () => {
    async function household(user: string, identifier: string, family: string) {
      const unitId = randomUUID();
      const familyId = randomUUID();
      await dataSource.query(
        `INSERT INTO "units" ("id", "organizationId", "number", "identifier") VALUES ($1, $2, $3, $3)`,
        [unitId, organizationId, identifier],
      );
      await dataSource.query(
        `INSERT INTO "families" ("id", "organizationId", "name", "unit_id") VALUES ($1, $2, $3, $4)`,
        [familyId, organizationId, family, unitId],
      );
      await dataSource.query(
        `UPDATE "user" SET "familyId" = $1 WHERE "id" = $2`,
        [familyId, user],
      );
      return { unitId, familyId };
    }

    it('findLatestConfig: sin identificaciones, null', async () => {
      expect(await review.findLatestConfig(organizationId)).toBeNull();
    });

    it('findLatestConfig: toma la identificación MÁS RECIENTE por createdAt (no por cruce), sin cruzar condominios, en una sola consulta', async () => {
      const otherOrg = await createOrganization();
      const old = await createPassage(new Date('2026-12-12T12:00:00Z'));
      const recent = await createPassage(new Date('2026-12-01T12:00:00Z'));
      const foreign = await createPassage(new Date(), otherOrg);
      await record(old, incoming(null, { threshold: 0.4, minMargin: 0.05 }));
      await record(
        recent,
        incoming(null, { threshold: 0.55, minMargin: 0.08, model: 'm2' }),
      );
      await record(
        foreign,
        incoming(null, { threshold: 0.9, minMargin: 0.5 }),
        otherOrg,
      );
      await dataSource.query(
        `UPDATE "face_identifications" SET "createdAt" = '2026-12-05T00:00:00Z' WHERE "passageId" = $1`,
        [old],
      );
      await dataSource.query(
        `UPDATE "face_identifications" SET "createdAt" = '2026-12-10T00:00:00Z' WHERE "passageId" = $1`,
        [recent],
      );

      const spy = jest.spyOn(dataSource, 'query');
      const latest = await review.findLatestConfig(organizationId);
      const calls = spy.mock.calls.length;
      spy.mockRestore();

      expect(calls).toBe(1);
      expect(latest).toEqual({
        threshold: 0.55,
        minMargin: 0.08,
        model: 'm2',
        usedAt: new Date('2026-12-10T00:00:00Z'),
      });
      expect(await review.findLatestConfig(otherOrg)).toMatchObject({
        threshold: 0.9,
      });
    });

    it('la lista trae la casa y familia de la persona confirmada, en la misma consulta; sin hogar, null; otro condominio no se mezcla', async () => {
      const withHome = await enrolledPerson(1, organizationId, MODEL, 'Ana');
      const homeless = await enrolledPerson(2, organizationId, MODEL, 'Beto');
      const { unitId, familyId } = await household(
        withHome,
        'Casa 7',
        'Familia Soto',
      );
      const reviewer = await createUser();
      const a = await createPassage(new Date(Date.now() - 2000));
      const b = await createPassage(new Date(Date.now() - 1000));
      const c = await createPassage();
      await record(a, incoming(withHome));
      await record(b, incoming(homeless));
      await record(c, incoming(null));
      await review.saveReview(
        organizationId,
        a,
        'confirmed',
        withHome,
        reviewer,
      );
      await review.saveReview(
        organizationId,
        b,
        'confirmed',
        homeless,
        reviewer,
      );
      await review.saveReview(organizationId, c, 'unknown', null, reviewer);

      const spy = jest.spyOn(dataSource, 'query');
      const page = await review.listReviewRows(organizationId, {}, 25, 0);
      const calls = spy.mock.calls.length;
      spy.mockRestore();

      expect(calls).toBe(2);
      const byPassage = (id: string) =>
        page.rows.find((r) => r.passageId === id);
      expect(byPassage(a)?.confirmed).toEqual({
        id: withHome,
        name: 'Ana',
        unit: { id: unitId, identifier: 'Casa 7' },
        family: { id: familyId, name: 'Familia Soto' },
      });
      expect(byPassage(b)?.confirmed).toEqual({
        id: homeless,
        name: 'Beto',
        unit: null,
        family: null,
      });
      expect(byPassage(c)?.confirmed).toBeNull();

      // La familia de otro condominio no se muestra como casa de este.
      await dataSource.query(
        `UPDATE "families" SET "organizationId" = $1 WHERE "id" = $2`,
        [await createOrganization(), familyId],
      );
      const moved = await review.listReviewRows(
        organizationId,
        { passageId: a },
        1,
        0,
      );
      expect(moved.rows[0].confirmed).toMatchObject({
        unit: null,
        family: null,
      });
    });
  });
});
