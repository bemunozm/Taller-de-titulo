import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../database/typeorm-options';
import {
  SET_BASED_SWEEPS,
  mediaApplyStatement,
  batchStatement,
  mediaBatchStatement,
} from '../privacy/retention-sql';
import { rowsOf } from '../privacy/sql-rows';
import { unitEmbedding } from '../test-utils/face-fixtures';
import {
  BIOMETRIC_CONSENT_TEXT_SHA256,
  BIOMETRIC_CONSENT_TEXT_VERSION,
} from './biometric-consent-version';
import {
  releasePurgedPhotos,
  releasePurgedShots,
  type PhotoDeleter,
} from './biometric-purge';
import {
  BiometricsRepository,
  invalidateDerived,
} from './biometrics.repository';
import {
  FACE_SAME_PERSON_MIN_SIMILARITY,
  MAX_CAMERA_CONFIRMED_PER_PERSON,
  type FacePose,
} from './biometrics.constants';
import { FaceCameraLearningRepository } from './face-camera-learning.repository';
import { FaceDerivedRepository } from './face-derived.repository';
import { FaceGalleryService } from './face-gallery.service';
import {
  FaceIdentificationRepository,
  findEligibleEnrollments,
  type IncomingIdentity,
} from './face-identification.repository';
import { FaceReviewRepository } from './face-review.repository';
import type { ConfigService } from '@nestjs/config';

/**
 * Precisión del reconocimiento facial contra un Postgres REAL (se salta sin
 * `BIOMETRICS_IT_DB`: BD temporal con las migraciones aplicadas). Cubre lo que
 * los dobles no pueden: UNIQUE parcial y trigger tras FaceAccuracy, que las
 * fuentes nuevas no cuenten para "registrada", la purga coherente, el
 * aprendizaje transaccional y la retención de los recortes.
 */
const databaseName = process.env.BIOMETRICS_IT_DB;
const suite = databaseName ? describe : describe.skip;
const MODEL = 'face-model-acc';

suite('Precisión facial (Postgres real)', () => {
  let dataSource: DataSource;
  let biometrics: BiometricsRepository;
  let identifications: FaceIdentificationRepository;
  let learning: FaceCameraLearningRepository;
  let derived: FaceDerivedRepository;
  let review: FaceReviewRepository;
  let organizationId: string;
  let cameraId: string;

  const config = (derivedOn: boolean) =>
    ({
      get: (name: string) =>
        name === 'FACE_GALLERY_DERIVED_ENABLED' ? String(derivedOn) : 'true',
    }) as unknown as ConfigService;

  beforeAll(async () => {
    dataSource = new DataSource(
      buildTypeOrmOptions(
        readerFromEnv({ ...process.env, DB_NAME: databaseName }),
      ),
    );
    await dataSource.initialize();
    biometrics = new BiometricsRepository(dataSource);
    identifications = new FaceIdentificationRepository(dataSource);
    learning = new FaceCameraLearningRepository(dataSource);
    derived = new FaceDerivedRepository(dataSource);
    review = new FaceReviewRepository(dataSource);
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  const q = async (sql: string, params: unknown[] = []) =>
    rowsOf(await dataSource.query(sql, params));

  async function createOrganization(): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Condominio', $2, now())`,
      [id, `org-${id}`],
    );
    return id;
  }

  async function createUser(name = 'Persona'): Promise<string> {
    const [row] = await q(
      `INSERT INTO "user" ("name", "email", "age") VALUES ($1, $2, 30) RETURNING "id"`,
      [name, `acc-${randomUUID()}@test.cl`],
    );
    const id = String(row.id);
    await dataSource.query(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, 'member', now())`,
      [randomUUID(), organizationId, id],
    );
    return id;
  }

  async function createPassage(): Promise<string> {
    const [row] = await q(
      `INSERT INTO "pedestrian_passages" ("organizationId", "cameraId", "direction", "crossedAt")
       VALUES ($1, $2, 'entry', now()) RETURNING "id"`,
      [organizationId, cameraId],
    );
    return String(row.id);
  }

  const grant = (user: string) =>
    biometrics.grantConsent({
      userId: user,
      organizationId,
      textVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
      adultDeclared: true,
      ageAtGrant: 30,
      ip: null,
      userAgent: null,
    });

  const selfie = (user: string, pose: FacePose, seed = 1) =>
    biometrics.storeEnrollment({
      organizationId,
      userId: user,
      pose,
      embedding: unitEmbedding(seed),
      model: MODEL,
      photoKey: `users/${user}/face/${randomUUID()}.jpg`,
      quality: 0.9,
      source: 'selfie',
      currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      minSimilarity: FACE_SAME_PERSON_MIN_SIMILARITY,
    });

  async function registered(seed = 1, name = 'Persona'): Promise<string> {
    const user = await createUser(name);
    await grant(user);
    for (const pose of ['front', 'left', 'right'] as const) {
      await selfie(user, pose, seed);
    }
    return user;
  }

  async function rawVector(
    user: string,
    source: 'camera_confirmed' | 'selfie_derived',
    seed: number,
    extra: {
      passage?: string;
      photoKey?: string | null;
      pose?: string;
      createdAt?: Date;
    } = {},
  ): Promise<string> {
    const [consent] = await q(
      `SELECT "id" FROM "biometric_consents" WHERE "userId" = $1 AND "revokedAt" IS NULL`,
      [user],
    );
    const photoKey =
      extra.photoKey === undefined
        ? source === 'camera_confirmed'
          ? `users/${user}/face/${randomUUID()}.jpg`
          : null
        : extra.photoKey;
    const [row] = await q(
      `INSERT INTO "face_enrollments"
         ("organizationId", "userId", "consentId", "pose", "embedding", "model", "photoKey", "quality", "source", "sourcePassageId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0.5, $8, $9, COALESCE($10, now())) RETURNING "id"`,
      [
        organizationId,
        user,
        consent.id,
        extra.pose ?? (source === 'camera_confirmed' ? 'camera' : 'front'),
        unitEmbedding(seed),
        MODEL,
        photoKey,
        source,
        extra.passage ?? null,
        extra.createdAt ?? null,
      ],
    );
    return String(row.id);
  }

  async function addShot(
    passageId: string,
    position: number,
    quality = 0.5,
    purgeAt: Date | null = null,
    createdAt: Date | null = null,
  ): Promise<string> {
    const key = `org/${organizationId}/pedestrian-passages/2026/12/04/${randomUUID()}-shot.jpg`;
    await dataSource.query(
      `INSERT INTO "pedestrian_passage_face_shots"
         ("organizationId", "passageId", "position", "key", "quality", "detScore", "norm", "dt", "purgeAt", "createdAt")
       VALUES ($1, $2, $3, $4, $5, 0.9, 20.5, -0.2, $6, COALESCE($7, now()))`,
      [organizationId, passageId, position, key, quality, purgeAt, createdAt],
    );
    return key;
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

  const record = (passageId: string, identity: IncomingIdentity) =>
    identifications.record(
      organizationId,
      passageId,
      cameraId,
      identity,
      BIOMETRIC_CONSENT_TEXT_VERSION,
    );

  const eligible = (
    user: string,
    sources?: readonly ('selfie' | 'camera_confirmed')[],
  ) =>
    findEligibleEnrollments(biometrics.execute, {
      organizationId,
      textVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      model: MODEL,
      userIds: [user],
      maxPeople: 1,
      withVectors: false,
      ...(sources ? { sources } : {}),
    });

  const count = async (sql: string, params: unknown[]) =>
    Number((await q(sql, params))[0].n);

  beforeEach(async () => {
    organizationId = await createOrganization();
    const [camera] = await q(
      `INSERT INTO "camera" ("name", "organizationId", "guardianFaceMode") VALUES ('Acceso', $1, 'shadow') RETURNING "id"`,
      [organizationId],
    );
    cameraId = String(camera.id);
  });

  describe('migración: índice único parcial y trigger', () => {
    it('dos vectores de cámara activos conviven; dos selfies de la misma pose, no', async () => {
      const user = await registered();
      await rawVector(user, 'camera_confirmed', 5);
      await rawVector(user, 'camera_confirmed', 6);

      await expect(
        dataSource.query(
          `INSERT INTO "face_enrollments"
             ("organizationId", "userId", "consentId", "pose", "embedding", "model", "photoKey", "quality", "source")
           SELECT "organizationId", "userId", "consentId", "pose", "embedding", "model", 'users/x/face/y.jpg', 0.5, 'selfie'
             FROM "face_enrollments" WHERE "userId" = $1 AND "pose" = 'front' AND "source" = 'selfie' AND "deletedAt" IS NULL`,
          [user],
        ),
      ).rejects.toMatchObject({ code: '23505' });
    });

    it('el trigger exige recorte a cámara, pero no a los derivados', async () => {
      const user = await registered();

      await expect(
        rawVector(user, 'camera_confirmed', 5, { photoKey: null }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        rawVector(user, 'selfie_derived', 5, { photoKey: null }),
      ).resolves.toEqual(expect.any(String));
    });
  });

  describe('"registrada" cuenta SOLO las selfies', () => {
    it('2 selfies + 3 de cámara no registran; 3 selfies sí', async () => {
      const user = await createUser();
      await grant(user);
      await selfie(user, 'front', 1);
      await selfie(user, 'left', 1);
      for (const seed of [5, 6, 7]) {
        await rawVector(user, 'camera_confirmed', seed);
      }
      expect(await eligible(user)).toHaveLength(0);

      await selfie(user, 'right', 1);
      expect((await eligible(user)).map((row) => row.source)).toEqual([
        'selfie',
        'selfie',
        'selfie',
      ]);
      expect(
        (await eligible(user, ['selfie', 'camera_confirmed'])).length,
      ).toBe(6);
    });

    it('estado propio y listado de administración ignoran cámara y derivados; la persona no los borra', async () => {
      const user = await registered();
      const cameraRow = await rawVector(user, 'camera_confirmed', 5);
      await rawVector(user, 'selfie_derived', 6);

      expect(
        (await biometrics.listActiveEnrollments(user, organizationId)).map(
          (e) => e.source,
        ),
      ).toEqual(['selfie', 'selfie', 'selfie']);
      const list = await biometrics.listConsentedUsers(
        organizationId,
        BIOMETRIC_CONSENT_TEXT_VERSION,
        10,
        0,
        user,
      );
      expect(list.items[0].activePoses).toBe(3);
      expect(
        await biometrics.deleteEnrollment(cameraRow, user, organizationId),
      ).toBeNull();
      expect(
        await biometrics.findOwnPhotoKey(cameraRow, user, organizationId),
      ).toBeNull();
      await expect(selfie(user, 'up', 1)).resolves.toBeDefined();
    });
  });

  describe('galería del worker con las tres fuentes', () => {
    it('entrega selfies + cámara; los derivados solo con el interruptor', async () => {
      const user = await registered(1);
      await rawVector(user, 'camera_confirmed', 5);
      await rawVector(user, 'selfie_derived', 6);

      const off = await new FaceGalleryService(
        config(false),
        biometrics,
      ).getGallery(organizationId, MODEL);
      const on = await new FaceGalleryService(
        config(true),
        biometrics,
      ).getGallery(organizationId, MODEL);

      expect('people' in off && off.people[0].vectors).toHaveLength(4);
      expect('people' in on && on.people[0].vectors).toHaveLength(5);
      expect(on.version).not.toBe(off.version);
    });

    it('quien solo tiene cámara y derivados no entra; revocar los saca', async () => {
      const lone = await createUser();
      await grant(lone);
      await rawVector(lone, 'camera_confirmed', 5);
      const full = await registered(2);
      await rawVector(full, 'camera_confirmed', 6);
      const service = new FaceGalleryService(config(true), biometrics);

      const before = await service.getGallery(organizationId, MODEL);
      expect('people' in before && before.people.map((p) => p.userId)).toEqual([
        full,
      ]);
      await biometrics.revokeAndPurge([full], 'self', null, organizationId);
      expect(await service.getGallery(organizationId, MODEL)).toMatchObject({
        people: [],
      });
    });
  });

  describe('derivados: coherencia con las selfies', () => {
    it('guardar o borrar una selfie descarta los derivados en la misma transacción', async () => {
      const user = await registered();
      await rawVector(user, 'selfie_derived', 6);
      await selfie(user, 'left', 3);
      const activeDerived = `SELECT count(*)::int AS n FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'selfie_derived' AND "deletedAt" IS NULL`;
      expect(await count(activeDerived, [user])).toBe(0);

      await rawVector(user, 'selfie_derived', 7);
      const [pick] = await q(
        `SELECT "id" FROM "face_enrollments" WHERE "userId" = $1 AND "pose" = 'right' AND "source" = 'selfie' AND "deletedAt" IS NULL`,
        [user],
      );
      await biometrics.deleteEnrollment(String(pick.id), user, organizationId);
      expect(await count(activeDerived, [user])).toBe(0);
    });

    it('invalidateDerived las deja purgadas; replaceDerived reemplaza, detecta selfies distintas (stale) y sin consentimiento descarta', async () => {
      const user = await registered();
      await rawVector(user, 'selfie_derived', 6);
      expect(
        await invalidateDerived(biometrics.execute, user, organizationId),
      ).toBe(1);
      await rawVector(user, 'selfie_derived', 6);
      const selfies = await derived.listSelfieSources(user, organizationId);
      const vectors = [
        {
          pose: 'front' as const,
          embedding: unitEmbedding(8),
          model: MODEL,
          quality: 0.9,
        },
        {
          pose: 'left' as const,
          embedding: unitEmbedding(9),
          model: MODEL,
          quality: 0.9,
        },
      ];
      const base = {
        organizationId,
        userId: user,
        currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
        vectors,
      };

      expect(
        await derived.replaceDerived({
          ...base,
          expectedSelfieIds: selfies.map((s) => s.id),
        }),
      ).toEqual({ kind: 'replaced', inserted: 2, removed: 1 });
      expect(
        await derived.replaceDerived({
          ...base,
          expectedSelfieIds: selfies.slice(1).map((s) => s.id),
        }),
      ).toEqual({ kind: 'stale' });
      await biometrics.revokeAndPurge([user], 'self', null, organizationId);
      expect(
        await derived.replaceDerived({ ...base, expectedSelfieIds: [] }),
      ).toEqual({ kind: 'consent_gone' });
    });

    it('listRegisteredUserIds: solo registradas, en orden y con cursor', async () => {
      const a = await registered(1);
      const b = await registered(2);
      const partial = await createUser();
      await grant(partial);
      await selfie(partial, 'front', 3);
      const sorted = [a, b].sort();
      const list = (after: string | null) =>
        derived.listRegisteredUserIds(
          organizationId,
          BIOMETRIC_CONSENT_TEXT_VERSION,
          after,
          10,
        );

      expect(await list(null)).toEqual(sorted);
      expect(await list(sorted[0])).toEqual([sorted[1]]);
      expect(
        await derived.isRegistered(
          a,
          organizationId,
          BIOMETRIC_CONSENT_TEXT_VERSION,
        ),
      ).toBe(true);
      expect(
        await derived.isRegistered(
          partial,
          organizationId,
          BIOMETRIC_CONSENT_TEXT_VERSION,
        ),
      ).toBe(false);
    });
  });

  describe('purga al revocar', () => {
    it('anula TODAS las fuentes y devuelve el recorte de cámara a borrar', async () => {
      const user = await registered();
      const cameraRow = await rawVector(user, 'camera_confirmed', 5);
      await rawVector(user, 'selfie_derived', 6);

      const outcome = await biometrics.revokeAndPurge(
        [user],
        'self',
        null,
        organizationId,
      );

      const rows = await q(
        `SELECT "embedding", "deletedAt", "purgedAt", "source" FROM "face_enrollments" WHERE "userId" = $1`,
        [user],
      );
      expect(
        rows.every((r) => r.embedding === null && r.deletedAt instanceof Date),
      ).toBe(true);
      expect(outcome.photos.map((p) => p.id)).toContain(cameraRow);
      expect(
        rows.find((r) => r.source === 'selfie_derived')?.purgedAt,
      ).toBeInstanceOf(Date);
    });

    it('marca los recortes de los pasos de la persona (identificada o confirmada) y NO los de otros; releasePurgedPhotos los libera', async () => {
      const person = await registered(1);
      const other = await registered(2);
      const matched = await createPassage();
      const confirmed = await createPassage();
      const otherPassage = await createPassage();
      await record(matched, incoming(person));
      await record(confirmed, incoming(null));
      await review.saveReview(
        organizationId,
        confirmed,
        'confirmed',
        person,
        other,
      );
      await record(otherPassage, incoming(other));
      await addShot(matched, 0);
      await addShot(confirmed, 0);
      const keep = await addShot(otherPassage, 0);

      const outcome = await biometrics.revokeAndPurge(
        [person],
        'self',
        null,
        organizationId,
      );

      const marked = await q(
        `SELECT "passageId", "purgeAt" FROM "pedestrian_passage_face_shots" WHERE "organizationId" = $1`,
        [organizationId],
      );
      const byPassage = new Map(
        marked.map((r) => [String(r.passageId), r.purgeAt]),
      );
      expect(byPassage.get(matched)).toBeInstanceOf(Date);
      expect(byPassage.get(confirmed)).toBeInstanceOf(Date);
      expect(byPassage.get(otherPassage)).toBeNull();

      const deleted: string[] = [];
      const deleter: PhotoDeleter = {
        deleteImages: (keys) => {
          deleted.push(...keys);
          return Promise.resolve({ failed: [] });
        },
      };
      await releasePurgedPhotos(
        deleter,
        biometrics.execute,
        outcome.photos,
        [],
      );
      expect(deleted.filter((k) => k.endsWith('-shot.jpg'))).toHaveLength(2);
      expect(deleted).not.toContain(keep);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM "pedestrian_passage_face_shots" WHERE "organizationId" = $1`,
          [organizationId],
        ),
      ).toBe(1);
    });

    it('si R2 falla conserva la fila marcada para el barrido técnico', async () => {
      const person = await registered(1);
      const passage = await createPassage();
      await record(passage, incoming(person));
      const failKey = await addShot(passage, 0);
      await biometrics.revokeAndPurge([person], 'self', null, organizationId);

      await releasePurgedShots(
        { deleteImages: (keys) => Promise.resolve({ failed: [...keys] }) },
        biometrics.execute,
      );

      expect(
        (
          await q(
            `SELECT "key" FROM "pedestrian_passage_face_shots" WHERE "passageId" = $1`,
            [passage],
          )
        ).map((r) => r.key),
      ).toEqual([failKey]);
    });

    it('pone en null el top1UserId de crops que citaban a la persona en identificaciones de OTROS', async () => {
      const person = await registered(1);
      const other = await registered(2);
      const passage = await createPassage();
      await record(
        passage,
        incoming(other, {
          crops: [
            { top1UserId: person, top1: 0.2, top2: 0.1 },
            { top1UserId: other, top1: 0.6, top2: 0.3 },
          ],
        }),
      );

      await biometrics.revokeAndPurge([person], 'self', null, organizationId);

      const [row] = await q(
        `SELECT "crops" FROM "face_identifications" WHERE "passageId" = $1`,
        [passage],
      );
      expect(row.crops).toEqual([
        { top1UserId: null, top1: 0.2, top2: 0.1 },
        { top1UserId: other, top1: 0.6, top2: 0.3 },
      ]);
    });
  });

  describe('ingesta de la identidad con aggregation y crops', () => {
    it('guarda aggregation y crops y depura a quien ya no está registrado', async () => {
      const present = await registered(1);
      const revoked = await registered(2);
      await biometrics.revokeAndPurge([revoked], 'self', null, organizationId);
      const passage = await createPassage();

      await record(
        passage,
        incoming(present, {
          aggregation: 'topk',
          crops: [
            { top1UserId: present, top1: 0.4, top2: 0.2 },
            { top1UserId: revoked, top1: 0.3, top2: 0.1 },
          ],
        }),
      );

      const [row] = await q(
        `SELECT "aggregation", "crops" FROM "face_identifications" WHERE "passageId" = $1`,
        [passage],
      );
      expect(row.aggregation).toBe('topk');
      expect(row.crops).toEqual([
        { top1UserId: present, top1: 0.4, top2: 0.2 },
        { top1UserId: null, top1: 0.3, top2: 0.1 },
      ]);
    });

    it('sin aggregation ni crops quedan NULL', async () => {
      const passage = await createPassage();
      await record(passage, incoming(null));
      const [row] = await q(
        `SELECT "aggregation", "crops" FROM "face_identifications" WHERE "passageId" = $1`,
        [passage],
      );
      expect(row.aggregation).toBeNull();
      expect(row.crops).toBeNull();
    });
  });

  describe('revisión: recortes, puntajes y acceso', () => {
    it('el listado trae los recortes vivos por posición; la propuesta, crops con nombres', async () => {
      const person = await registered(1, 'Ana Pérez');
      const passage = await createPassage();
      await record(
        passage,
        incoming(null, {
          aggregation: 'vote',
          crops: [{ top1UserId: person, top1: 0.18, top2: 0.1 }],
        }),
      );
      await addShot(passage, 1, 0.7);
      await addShot(passage, 0, 0.4);
      await addShot(passage, 2, 0.9, new Date());

      const { rows } = await review.listReviewRows(
        organizationId,
        { passageId: passage },
        1,
        0,
      );
      const proposal = await review.readProposal(organizationId, passage);

      expect(rows[0].shots.map((s) => [s.position, s.quality])).toEqual([
        [0, 0.4],
        [1, 0.7],
      ]);
      expect(rows[0].shots[0]).toMatchObject({
        detScore: 0.9,
        norm: 20.5,
        dt: -0.2,
      });
      expect(proposal?.aggregation).toBe('vote');
      expect(proposal?.crops).toEqual([
        {
          position: 0,
          top1User: { id: person, name: 'Ana Pérez' },
          top1: 0.18,
          top2: 0.1,
        },
      ]);
    });

    it('findShotKey: solo de un paso con identificación del condominio y sin marca de borrado', async () => {
      const person = await registered(1);
      const withId = await createPassage();
      const without = await createPassage();
      await record(withId, incoming(person));
      const key = await addShot(withId, 0);
      await addShot(without, 0);
      await addShot(withId, 1, 0.5, new Date());
      const otherOrg = await createOrganization();

      expect(await review.findShotKey(organizationId, withId, 0)).toBe(key);
      expect(await review.findShotKey(organizationId, without, 0)).toBeNull();
      expect(await review.findShotKey(organizationId, withId, 1)).toBeNull();
      expect(await review.findShotKey(otherOrg, withId, 0)).toBeNull();
    });
  });

  describe('aprendizaje desde confirmaciones', () => {
    const vector = (user: string, seed: number) => ({
      embedding: unitEmbedding(seed),
      model: MODEL,
      photoKey: `users/${user}/face/${randomUUID()}.jpg`,
      quality: 0.6,
    });
    const input = (
      user: string,
      passage: string,
      vectors: ReturnType<typeof vector>[],
    ) => ({
      organizationId,
      passageId: passage,
      userId: user,
      currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      minConsentVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      vectors,
    });

    async function confirmedPassage(user: string, reviewer: string) {
      const passage = await createPassage();
      await record(passage, incoming(user));
      await review.saveReview(
        organizationId,
        passage,
        'confirmed',
        user,
        reviewer,
      );
      return passage;
    }

    it('inserta camera_confirmed (pose camera, paso de origen), marca cameraLearnedAt y es idempotente', async () => {
      const person = await registered(1);
      const reviewer = await createUser('Revisor');
      const passage = await confirmedPassage(person, reviewer);

      const outcome = await learning.insertLearned(
        input(person, passage, [vector(person, 5), vector(person, 6)]),
      );
      expect(outcome).toMatchObject({
        kind: 'inserted',
        added: 2,
        evicted: [],
      });
      expect(
        await learning.insertLearned(
          input(person, passage, [vector(person, 7)]),
        ),
      ).toEqual({ kind: 'already' });

      const rows = await q(
        `SELECT "pose"::text AS pose, "sourcePassageId" FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'camera_confirmed'`,
        [person],
      );
      expect(rows).toEqual([
        { pose: 'camera', sourcePassageId: passage },
        { pose: 'camera', sourcePassageId: passage },
      ]);
      expect(
        (await learning.findCandidate(organizationId, passage))
          ?.cameraLearnedAt,
      ).toBeInstanceOf(Date);
    });

    it('tope por persona: se dan de baja los MÁS VIEJOS y se devuelve su recorte', async () => {
      const person = await registered(1);
      const reviewer = await createUser('Revisor');
      const olds: string[] = [];
      for (let i = 0; i < MAX_CAMERA_CONFIRMED_PER_PERSON; i += 1) {
        olds.push(
          await rawVector(person, 'camera_confirmed', 20 + i, {
            createdAt: new Date(Date.now() - (100 - i) * 60_000),
          }),
        );
      }
      const passage = await confirmedPassage(person, reviewer);

      const outcome = await learning.insertLearned(
        input(person, passage, [
          vector(person, 5),
          vector(person, 6),
          vector(person, 7),
        ]),
      );

      expect(outcome.kind).toBe('inserted');
      if (outcome.kind !== 'inserted') return;
      expect(outcome.evicted.map((p) => p.id).sort()).toEqual(
        olds.slice(0, 3).sort(),
      );
      expect(
        await count(
          `SELECT count(*)::int AS n FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'camera_confirmed' AND "deletedAt" IS NULL`,
          [person],
        ),
      ).toBe(MAX_CAMERA_CONFIRMED_PER_PERSON);
    });

    it('decisión cambiada (stale) o persona revocada (consent_gone): no inserta nada', async () => {
      const person = await registered(1);
      const reviewer = await createUser('Revisor');
      const stalePassage = await confirmedPassage(person, reviewer);
      await review.saveReview(
        organizationId,
        stalePassage,
        'unknown',
        null,
        reviewer,
      );
      expect(
        await learning.insertLearned(
          input(person, stalePassage, [vector(person, 5)]),
        ),
      ).toEqual({ kind: 'stale' });

      const gonePassage = await confirmedPassage(person, reviewer);
      await biometrics.revokeAndPurge([person], 'self', null, organizationId);
      expect(
        await learning.insertLearned(
          input(person, gonePassage, [vector(person, 5)]),
        ),
      ).toEqual({ kind: 'consent_gone' });
      expect(
        await count(
          `SELECT count(*)::int AS n FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'camera_confirmed'`,
          [person],
        ),
      ).toBe(0);
    });

    it('retractForPassage retira SOLO los vectores de ese paso y persona', async () => {
      const person = await registered(1);
      const reviewer = await createUser('Revisor');
      const passage = await confirmedPassage(person, reviewer);
      const mine = await rawVector(person, 'camera_confirmed', 5, { passage });
      const other = await rawVector(person, 'camera_confirmed', 6, {
        passage: await createPassage(),
      });

      const photos = await learning.retractForPassage(
        organizationId,
        passage,
        person,
      );

      expect(photos.map((p) => p.id)).toEqual([mine]);
      const rows = await q(
        `SELECT "id", "deletedAt" FROM "face_enrollments" WHERE "id" = ANY($1::uuid[])`,
        [[mine, other]],
      );
      const state = new Map(rows.map((r) => [String(r.id), r.deletedAt]));
      expect(state.get(mine)).toBeInstanceOf(Date);
      expect(state.get(other)).toBeNull();
    });

    it('saveReview deja cameraLearnedAt en NULL al cambiar; findBestShots ordena por calidad sin los marcados; findPending solo lo pendiente', async () => {
      const person = await registered(1);
      const reviewer = await createUser('Revisor');
      const passage = await confirmedPassage(person, reviewer);
      await addShot(passage, 0, 0.3);
      await addShot(passage, 1, 0.9);
      await addShot(passage, 2, 0.6);
      await addShot(passage, 3, 0.95, new Date());

      expect(
        (await learning.findBestShots(organizationId, passage, 3)).map(
          (s) => s.position,
        ),
      ).toEqual([1, 2, 0]);
      expect(
        (await learning.findPending(24, 50)).map((p) => p.passageId),
      ).toContain(passage);
      await learning.markLearned(organizationId, passage);
      expect(
        (await learning.findPending(24, 50)).map((p) => p.passageId),
      ).not.toContain(passage);

      await review.saveReview(
        organizationId,
        passage,
        'unknown',
        null,
        reviewer,
      );
      expect(
        (await learning.findCandidate(organizationId, passage))
          ?.cameraLearnedAt,
      ).toBeNull();
    });
  });

  describe('retención y cascadas de los recortes de auditoría', () => {
    const sweep = (category: string) => {
      const found = SET_BASED_SWEEPS.find((s) => s.category === category);
      if (!found) throw new Error(category);
      return found;
    };

    it('el barrido pedestrianPassageFaceShots toma solo los vencidos y borra la fila con la clave leída', async () => {
      const passage = await createPassage();
      const oldKey = await addShot(
        passage,
        0,
        0.5,
        null,
        new Date(Date.now() - 60 * 24 * 3600_000),
      );
      await addShot(passage, 1);
      const shots = sweep('pedestrianPassageFaceShots');

      const batch = mediaBatchStatement(shots, 30, 100, []);
      const mine = rowsOf(
        await dataSource.query(batch.sql, [...batch.params]),
      ).filter((r) => r.mediaKey === oldKey);
      expect(mine).toHaveLength(1);
      const apply = mediaApplyStatement(shots, [
        { id: String(mine[0].id), mediaKey: oldKey },
      ]);
      await dataSource.query(apply.sql, [...apply.params]);

      expect(
        (
          await q(
            `SELECT "position" FROM "pedestrian_passage_face_shots" WHERE "passageId" = $1`,
            [passage],
          )
        ).map((r) => r.position),
      ).toEqual([1]);
    });

    it('el barrido técnico toma los marcados hace más de 10 min', async () => {
      const passage = await createPassage();
      const stale = await addShot(
        passage,
        0,
        0.5,
        new Date(Date.now() - 3600_000),
      );
      await addShot(passage, 1, 0.5, new Date());

      const batch = mediaBatchStatement(
        sweep('pedestrianPassageFaceShotsPurge'),
        0,
        100,
        [],
      );
      const rows = rowsOf(await dataSource.query(batch.sql, [...batch.params]));

      expect(
        rows
          .map((r) => r.mediaKey)
          .filter((k) => String(k).includes(organizationId)),
      ).toEqual([stale]);
    });

    it('borrar el paso borra sus recortes (CASCADE) y la posición es única', async () => {
      const passage = await createPassage();
      await addShot(passage, 0);
      await expect(addShot(passage, 0)).rejects.toMatchObject({
        code: '23505',
      });
      await dataSource.query(
        `DELETE FROM "pedestrian_passages" WHERE "id" = $1`,
        [passage],
      );
      expect(
        await q(
          `SELECT 1 FROM "pedestrian_passage_face_shots" WHERE "passageId" = $1`,
          [passage],
        ),
      ).toHaveLength(0);
    });
  });

  describe('endurecimiento del aprendizaje de cámara (auditoría de seguridad)', () => {
    const vector = (user: string, seed: number) => ({
      embedding: unitEmbedding(seed),
      model: MODEL,
      photoKey: `users/${user}/face/${randomUUID()}.jpg`,
      quality: 0.6,
    });
    const sweepOf = (category: string) => {
      const found = SET_BASED_SWEEPS.find((s) => s.category === category);
      if (!found) throw new Error(category);
      return found;
    };

    async function confirmedPassage(user: string, reviewer: string) {
      const passage = await createPassage();
      await record(passage, incoming(user));
      await review.saveReview(
        organizationId,
        passage,
        'confirmed',
        user,
        reviewer,
      );
      return passage;
    }

    it('insertLearned respeta la versión mínima del consentimiento (2.1 > 2.0: consent_version y no inserta nada)', async () => {
      const person = await registered(1);
      const reviewer = await createUser('Revisor');
      const passage = await confirmedPassage(person, reviewer);
      const base = {
        organizationId,
        passageId: passage,
        userId: person,
        currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
        vectors: [vector(person, 5), vector(person, 6)],
      };

      expect(
        await learning.insertLearned({ ...base, minConsentVersion: '2.1' }),
      ).toEqual({ kind: 'consent_version' });
      expect(
        await count(
          `SELECT count(*) AS n FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'camera_confirmed'`,
          [person],
        ),
      ).toBe(0);
      expect(
        await learning.insertLearned({ ...base, minConsentVersion: '2.0' }),
      ).toMatchObject({ kind: 'inserted', added: 2 });
      expect(
        await learning.findConsentTextVersion(organizationId, person),
      ).toBe(BIOMETRIC_CONSENT_TEXT_VERSION);
    });

    it('retiro administrativo: lista, retira UNO, retira TODOS, solo del condominio y sin tocar selfies ni otras personas', async () => {
      const person = await registered(1);
      const other = await registered(2);
      const keep = await rawVector(other, 'camera_confirmed', 9);
      const a = await rawVector(person, 'camera_confirmed', 5);
      const b = await rawVector(person, 'camera_confirmed', 6);
      const otherOrg = await createOrganization();

      const listed = await learning.listCameraVectors(organizationId, person);
      expect(listed.map((v) => v.id).sort()).toEqual([a, b].sort());
      expect(await learning.listCameraVectors(otherOrg, person)).toEqual([]);
      // Otro condominio no retira nada.
      expect(
        await learning.retractCameraVectors(otherOrg, person, null),
      ).toEqual([]);

      const one = await learning.retractCameraVectors(
        organizationId,
        person,
        a,
      );
      expect(one).toHaveLength(1);
      // Un vector ajeno (de otra persona) no se retira con el id de otra.
      expect(
        await learning.retractCameraVectors(organizationId, person, keep),
      ).toEqual([]);
      const rest = await learning.retractCameraVectors(
        organizationId,
        person,
        null,
      );
      expect(rest).toHaveLength(1);
      expect(await learning.listCameraVectors(organizationId, person)).toEqual(
        [],
      );

      const [row] = await q(
        `SELECT "embedding", "deletedAt" FROM "face_enrollments" WHERE "id" = $1`,
        [a],
      );
      expect(row.embedding).toBeNull();
      expect(row.deletedAt).toBeInstanceOf(Date);
      expect(
        (await learning.listCameraVectors(organizationId, other)).map(
          (v) => v.id,
        ),
      ).toEqual([keep]);
      // Las selfies de la persona siguen.
      expect(
        await count(
          `SELECT count(*) AS n FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'selfie' AND "deletedAt" IS NULL`,
          [person],
        ),
      ).toBe(3);
    });

    it('TTL: el barrido faceCameraLearnedExpired da de baja SOLO los camera_confirmed vencidos (selfies y recientes no)', async () => {
      const person = await registered(1);
      const old = new Date(Date.now() - 200 * 24 * 3600_000);
      const expired = await rawVector(person, 'camera_confirmed', 5, {
        createdAt: old,
      });
      const fresh = await rawVector(person, 'camera_confirmed', 6);
      const derivedOld = await rawVector(person, 'selfie_derived', 7, {
        createdAt: old,
      });
      const sweep = sweepOf('faceCameraLearnedExpired');

      const stmt = batchStatement(sweep, 180, 100);
      const [{ affected }] = rowsOf(
        await dataSource.query(stmt.sql, [...stmt.params]),
      );

      expect(Number(affected)).toBeGreaterThanOrEqual(1);
      const state = async (id: string) =>
        (
          await q(
            `SELECT "embedding", "deletedAt", "photoKey" FROM "face_enrollments" WHERE "id" = $1`,
            [id],
          )
        )[0];
      expect((await state(expired)).embedding).toBeNull();
      expect((await state(expired)).deletedAt).toBeInstanceOf(Date);
      // El recorte queda para que faceEnrollmentsPurge lo borre de R2.
      expect((await state(expired)).photoKey).not.toBeNull();
      expect((await state(fresh)).deletedAt).toBeNull();
      expect((await state(derivedOld)).deletedAt).toBeNull();
      expect(
        await count(
          `SELECT count(*) AS n FROM "face_enrollments" WHERE "userId" = $1 AND "source" = 'selfie' AND "deletedAt" IS NULL`,
          [person],
        ),
      ).toBe(3);
    });

    it('purga al revocar: marca también los recortes de pasos cuyo crops cita a la persona (aunque la fila sobreviva)', async () => {
      const person = await registered(1);
      const other = await registered(2);
      const citing = await createPassage();
      await record(
        citing,
        incoming(other, {
          crops: [{ top1UserId: person, top1: 0.2, top2: 0.1 }],
        }),
      );
      const citingKey = await addShot(citing, 0);
      const unrelated = await createPassage();
      await record(unrelated, incoming(other));
      const unrelatedKey = await addShot(unrelated, 0);

      await biometrics.revokeAndPurge([person], 'self', null, organizationId);

      const marked = async (key: string) =>
        (
          await q(
            `SELECT "purgeAt" FROM "pedestrian_passage_face_shots" WHERE "key" = $1`,
            [key],
          )
        )[0];
      expect((await marked(citingKey)).purgeAt).toBeInstanceOf(Date);
      expect((await marked(unrelatedKey)).purgeAt).toBeNull();
      // La fila sobrevive (es de otra persona) y ya no cita a la revocada.
      const [row] = await q(
        `SELECT "crops" FROM "face_identifications" WHERE "passageId" = $1`,
        [citing],
      );
      expect(row.crops).toEqual([{ top1UserId: null, top1: 0.2, top2: 0.1 }]);
      // Limpieza: `releasePurgedShots` es global y otras pruebas cuentan sus marcados.
      await dataSource.query(
        `DELETE FROM "pedestrian_passage_face_shots" WHERE "purgeAt" IS NOT NULL AND "organizationId" = $1`,
        [organizationId],
      );
    });

    it('purgar con filas cuyo crops NO es un arreglo (objeto, escalar, null) no falla y sí marca/limpia las que citan', async () => {
      const person = await registered(1);
      const other = await registered(2);
      const weird = ['{"a":1}', '"texto"', '7', 'null'];
      const weirdPassages: string[] = [];
      for (const value of weird) {
        const passage = await createPassage();
        await record(passage, incoming(other));
        await dataSource.query(
          `UPDATE "face_identifications" SET "crops" = $2::jsonb WHERE "passageId" = $1`,
          [passage, value],
        );
        weirdPassages.push(passage);
      }
      const citing = await createPassage();
      await record(
        citing,
        incoming(other, {
          crops: [{ top1UserId: person, top1: 0.2, top2: 0.1 }],
        }),
      );
      const citingKey = await addShot(citing, 0);

      await expect(
        biometrics.revokeAndPurge([person], 'self', null, organizationId),
      ).resolves.toBeDefined();

      const [row] = await q(
        `SELECT "crops" FROM "face_identifications" WHERE "passageId" = $1`,
        [citing],
      );
      expect(row.crops).toEqual([{ top1UserId: null, top1: 0.2, top2: 0.1 }]);
      for (const passage of weirdPassages) {
        expect(
          await count(
            `SELECT count(*) AS n FROM "face_identifications" WHERE "passageId" = $1`,
            [passage],
          ),
        ).toBe(1);
      }
      expect(citingKey).toBeDefined();
      await dataSource.query(
        `DELETE FROM "pedestrian_passage_face_shots" WHERE "purgeAt" IS NOT NULL AND "organizationId" = $1`,
        [organizationId],
      );
    });

    it('la propuesta solo nombra a personas de ESTE condominio (un id ajeno en crops sale sin nombre)', async () => {
      const mine = await registered(1, 'Ana Local');
      const otherOrg = await createOrganization();
      const [foreign] = await q(
        `INSERT INTO "user" ("name", "email", "age") VALUES ('Ajena Secreta', $1, 30) RETURNING "id"`,
        [`acc-${randomUUID()}@test.cl`],
      );
      await dataSource.query(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, 'member', now())`,
        [randomUUID(), otherOrg, foreign.id],
      );
      const passage = await createPassage();
      await record(passage, incoming(null));
      // La ingesta depura a quien no está registrado: el id ajeno se escribe directo.
      await dataSource.query(
        `UPDATE "face_identifications" SET "crops" = $2::jsonb WHERE "passageId" = $1`,
        [
          passage,
          JSON.stringify([
            { top1UserId: mine, top1: 0.5, top2: 0.1 },
            { top1UserId: String(foreign.id), top1: 0.4, top2: 0.1 },
          ]),
        ],
      );

      const proposal = await review.readProposal(organizationId, passage);

      expect(proposal?.crops?.map((c) => c.top1User?.name)).toEqual([
        'Ana Local',
        '',
      ]);
    });

    it('summarizeLearnedVectors: cuenta y fecha del último de cámara y derivados activos (sin los de baja)', async () => {
      const person = await registered(1);
      await rawVector(person, 'camera_confirmed', 5, {
        createdAt: new Date('2026-11-01T00:00:00Z'),
      });
      await rawVector(person, 'camera_confirmed', 6, {
        createdAt: new Date('2026-12-01T00:00:00Z'),
      });
      const gone = await rawVector(person, 'camera_confirmed', 7);
      await learning.retractCameraVectors(organizationId, person, gone);
      await rawVector(person, 'selfie_derived', 8);

      const summary = await biometrics.summarizeLearnedVectors(
        person,
        organizationId,
      );

      expect(summary.cameraConfirmed.count).toBe(2);
      expect(summary.cameraConfirmed.lastAt?.toISOString()).toBe(
        '2026-12-01T00:00:00.000Z',
      );
      expect(summary.derived.count).toBe(1);
      expect(
        await biometrics.summarizeLearnedVectors(
          person,
          await createOrganization(),
        ),
      ).toEqual({
        cameraConfirmed: { count: 0, lastAt: null },
        derived: { count: 0, lastAt: null },
      });
    });
  });
});
