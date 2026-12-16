/* eslint-disable @typescript-eslint/no-unsafe-member-access -- los dobles de jest.fn() devuelven any en mock.calls */
import { HttpException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import type { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import type { MediaService } from '../storage/media.service';
import type { StorageService } from '../storage/storage.service';
import { fakeJpeg } from '../test-utils/face-fixtures';
import { EMBEDDING_BYTES } from './biometrics.constants';
import {
  FaceAnalysisBusyError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
} from '../workers/face-analysis';
import type { WorkerNotifierService } from '../workers/worker-notifier.service';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import type { FaceCameraLearningRepository } from './face-camera-learning.repository';
import { FaceCameraLearningService } from './face-camera-learning.service';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const PASSAGE = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const PERSON = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const REVIEWER = 'a0000000-0000-4000-8000-000000000009';
const OTHER = 'b0000000-0000-4000-8000-0000000000bb';

/** Vector unitario con `weights` en las primeras componentes (cosenos exactos y controlables). */
function vec(...weights: number[]): Buffer {
  const bytes = Buffer.alloc(EMBEDDING_BYTES);
  const norm = Math.sqrt(weights.reduce((sum, w) => sum + w * w, 0));
  weights.forEach((w, i) => bytes.writeFloatLE(w / norm, i * 4));
  return bytes;
}
/** Una selfie de la persona confirmada: el eje 0. */
const SELFIE = vec(1);
/** Un recorte que se parece a la persona (coseno 0,9) y a nadie más. */
const GOOD = vec(0.9, 0, Math.sqrt(1 - 0.81));

describe('FaceCameraLearningService', () => {
  let env: Record<string, string | undefined>;
  let repo: Record<string, jest.Mock>;
  let embedAligned: jest.Mock;
  let put: jest.Mock;
  let readImage: jest.Mock;
  let deleteImages: jest.Mock;
  let auditLog: jest.Mock;
  let service: FaceCameraLearningService;

  const confirmedCandidate = {
    reviewOutcome: 'confirmed',
    confirmedUserId: PERSON,
    reviewedById: REVIEWER,
    model: 'm',
    cameraLearnedAt: null,
  };
  const embedded = (n: number, embedding: Buffer = GOOD) =>
    Array.from({ length: n }, () => ({
      embedding,
      norm: 20,
      model: 'm',
      derived: [],
    }));
  /** Galería: la selfie de la persona y, de otra persona, un vector alejado. */
  const galleryRows = (params: unknown[]) =>
    params[3] === null
      ? [
          {
            id: 'o1',
            userId: OTHER,
            createdAt: new Date(),
            source: 'selfie',
            embedding: vec(0, 1),
          },
        ]
      : [
          {
            id: 'e1',
            userId: PERSON,
            createdAt: new Date(),
            source: 'selfie',
            embedding: SELFIE,
          },
        ];

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    env = {
      FACE_ENROLLMENT_ENABLED: 'true',
      FACE_CAMERA_LEARNING_ENABLED: 'true',
    };
    const config = {
      get: (name: string) => env[name],
    } as unknown as ConfigService;
    repo = {
      // `findEligibleEnrollments` usa `execute`: una persona registrada.
      execute: jest
        .fn()
        .mockImplementation((_sql: string, params: unknown[]) =>
          Promise.resolve(galleryRows(params)),
        ),
      findConsentTextVersion: jest.fn().mockResolvedValue('2.0'),
      listCameraVectors: jest.fn().mockResolvedValue([]),
      retractCameraVectors: jest.fn().mockResolvedValue([]),
      findCandidate: jest.fn().mockResolvedValue(confirmedCandidate),
      findBestShots: jest.fn().mockResolvedValue([
        { position: 1, key: 'k1', quality: 0.9 },
        { position: 0, key: 'k0', quality: 0.5 },
      ]),
      insertLearned: jest
        .fn()
        .mockResolvedValue({ kind: 'inserted', added: 2, evicted: [] }),
      markLearned: jest.fn().mockResolvedValue(undefined),
      retractForPassage: jest.fn().mockResolvedValue([]),
      findPending: jest.fn().mockResolvedValue([]),
    };
    embedAligned = jest.fn().mockResolvedValue(embedded(2));
    put = jest.fn().mockResolvedValue(undefined);
    readImage = jest.fn().mockImplementation(() =>
      Promise.resolve({
        stream: Readable.from([fakeJpeg(400)]),
        contentType: 'image/jpeg',
        contentLength: 400,
      }),
    );
    deleteImages = jest.fn().mockResolvedValue({ deleted: [], failed: [] });
    auditLog = jest.fn().mockResolvedValue(undefined);
    service = new FaceCameraLearningService(
      repo as unknown as FaceCameraLearningRepository,
      config,
      { embedAligned } as unknown as WorkerNotifierService,
      { put } as unknown as StorageService,
      { readImage, deleteImages } as unknown as MediaService,
      new FaceAnalysisLimiter(config),
      { log: auditLog } as unknown as AuditService,
    );
    service.retryDelaysMs = [1, 1];
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('learnFromPassage', () => {
    it('lee los mejores recortes, pide los vectores al manager (degrade false), sube un recorte propio por vector, inserta y audita quién confirmó', async () => {
      const result = await service.learnFromPassage(ORG, PASSAGE);

      expect(result).toEqual({ kind: 'learned', added: 2, evicted: 0 });
      expect(repo.findBestShots).toHaveBeenCalledWith(ORG, PASSAGE, 3);
      expect(embedAligned).toHaveBeenCalledWith(
        [expect.any(Buffer), expect.any(Buffer)],
        false,
      );
      expect(put).toHaveBeenCalledTimes(2);
      const keys = put.mock.calls.map((c) => c[0] as string);
      for (const key of keys) {
        expect(key).toMatch(
          new RegExp(`^users/${PERSON}/face/[0-9a-f-]{36}\\.jpg$`),
        );
      }
      const input = repo.insertLearned.mock.calls[0][0] as {
        vectors: Array<{ photoKey: string; quality: number; model: string }>;
        userId: string;
      };
      expect(input.userId).toBe(PERSON);
      expect(input.vectors.map((v) => v.photoKey)).toEqual(keys);
      expect(input.vectors.map((v) => v.quality)).toEqual([0.9, 0.5]);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.FACE_CAMERA_LEARN,
          userId: REVIEWER,
          entityId: PASSAGE,
          newValue: {
            passageId: PASSAGE,
            outcome: 'learned',
            vectorsAdded: 2,
            vectorsEvicted: 0,
            accepted: 2,
            discarded: 0,
            discardedByReason: {},
          },
        }),
      );
      // Nunca la persona ni imágenes en la auditoría.
      expect(JSON.stringify(auditLog.mock.calls[0][0])).not.toContain(PERSON);
    });

    it('libera los recortes de los vectores que el tope dio de baja', async () => {
      repo.insertLearned.mockResolvedValue({
        kind: 'inserted',
        added: 2,
        evicted: [{ id: 'old', photoKey: 'users/u/face/old.jpg' }],
      });

      const result = await service.learnFromPassage(ORG, PASSAGE);

      expect(result).toMatchObject({ evicted: 1 });
      expect(deleteImages).toHaveBeenCalledWith(['users/u/face/old.jpg']);
    });

    it.each([
      ['la función apagada', { FACE_ENROLLMENT_ENABLED: 'false' }],
      [
        'el aprendizaje apagado',
        {
          FACE_ENROLLMENT_ENABLED: 'true',
          FACE_CAMERA_LEARNING_ENABLED: 'false',
        },
      ],
    ])('con %s no hace nada', async (_name, values) => {
      env = values;

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'disabled',
      });
      expect(repo.findCandidate).not.toHaveBeenCalled();
      expect(embedAligned).not.toHaveBeenCalled();
    });

    it('un paso no confirmado o ya aprendido se omite sin llamar al manager', async () => {
      repo.findCandidate.mockResolvedValueOnce({
        ...confirmedCandidate,
        reviewOutcome: 'unknown',
        confirmedUserId: null,
      });
      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'not_confirmed',
      });
      repo.findCandidate.mockResolvedValueOnce({
        ...confirmedCandidate,
        cameraLearnedAt: new Date(),
      });
      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'already_learned',
      });
      repo.findCandidate.mockResolvedValueOnce(null);
      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'not_confirmed',
      });
      expect(embedAligned).not.toHaveBeenCalled();
    });

    it('una persona que ya no está registrada se marca como procesada y no se aprende', async () => {
      repo.execute.mockResolvedValue([]);

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'not_registered',
      });
      expect(repo.markLearned).toHaveBeenCalledWith(ORG, PASSAGE);
      expect(embedAligned).not.toHaveBeenCalled();
    });

    it('sin recortes (o ya borrados de R2) se marca como procesada', async () => {
      repo.findBestShots.mockResolvedValueOnce([]);
      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'no_shots',
      });
      readImage.mockResolvedValue(null);
      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'no_shots',
      });
      expect(repo.markLearned).toHaveBeenCalledTimes(2);
    });

    it('si el manager rechaza los recortes (respuesta inválida) no se reintenta: procesada sin aprender', async () => {
      embedAligned.mockRejectedValue(new FaceAnalysisInvalidResponseError('x'));

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'invalid_crops',
      });
      expect(repo.markLearned).toHaveBeenCalled();
    });

    it.each([
      ['manager caído', () => new FaceAnalysisUnavailableError()],
      ['manager ocupado', () => new FaceAnalysisBusyError()],
    ])(
      '%s: lanza (reintentable) y NO marca como procesada',
      async (_name, error) => {
        embedAligned.mockRejectedValue(error());

        await expect(
          service.learnFromPassage(ORG, PASSAGE),
        ).rejects.toBeDefined();
        expect(repo.markLearned).not.toHaveBeenCalled();
        expect(repo.insertLearned).not.toHaveBeenCalled();
      },
    );

    it.each(['stale', 'consent_gone', 'already'] as const)(
      'si la transacción responde %s se borran los recortes subidos y no se audita',
      async (kind) => {
        repo.insertLearned.mockResolvedValue({ kind });

        const result = await service.learnFromPassage(ORG, PASSAGE);

        expect(result.kind).toBe('skipped');
        expect(deleteImages).toHaveBeenCalledWith(
          put.mock.calls.map((c) => c[0] as string),
        );
        expect(auditLog).not.toHaveBeenCalled();
      },
    );

    it('si falla la subida a R2 o la transacción, borra lo ya subido y propaga', async () => {
      put
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('r2'));

      await expect(
        service.learnFromPassage(ORG, PASSAGE),
      ).rejects.toBeDefined();
      expect(deleteImages).toHaveBeenCalledTimes(1);
      expect(repo.insertLearned).not.toHaveBeenCalled();

      put.mockReset().mockResolvedValue(undefined);
      repo.insertLearned.mockRejectedValue(new Error('db'));
      await expect(service.learnFromPassage(ORG, PASSAGE)).rejects.toThrow(
        'db',
      );
      expect(deleteImages).toHaveBeenCalledTimes(2);
    });

    it('no hay cupo global de análisis: 429 reintentable, sin llamar al manager', async () => {
      const limiter = (service as unknown as { limiter: FaceAnalysisLimiter })
        .limiter;
      const holds = Array.from({ length: limiter.maxConcurrent }, () =>
        limiter.acquireGlobal(),
      );

      const attempt = service.learnFromPassage(ORG, PASSAGE);

      await expect(attempt).rejects.toBeInstanceOf(HttpException);
      expect(embedAligned).not.toHaveBeenCalled();
      holds.forEach((release) => release());
    });

    it('un fallo al auditar no deshace lo aprendido', async () => {
      auditLog.mockRejectedValue(new Error('audit'));

      await expect(
        service.learnFromPassage(ORG, PASSAGE),
      ).resolves.toMatchObject({ kind: 'learned' });
    });
  });

  describe('learnWithRetry', () => {
    it('reintenta con espera cuando el manager está caído y termina aprendiendo', async () => {
      embedAligned
        .mockRejectedValueOnce(new FaceAnalysisUnavailableError())
        .mockRejectedValueOnce(new FaceAnalysisBusyError())
        .mockResolvedValue(embedded(2));

      const result = await service.learnWithRetry(ORG, PASSAGE);

      expect(result).toMatchObject({ kind: 'learned' });
      expect(embedAligned).toHaveBeenCalledTimes(3);
    });

    it('con el manager caído tras todos los reintentos queda pendiente (null) sin lanzar ni marcar', async () => {
      embedAligned.mockRejectedValue(new FaceAnalysisUnavailableError());

      expect(await service.learnWithRetry(ORG, PASSAGE)).toBeNull();
      expect(embedAligned).toHaveBeenCalledTimes(3);
      expect(repo.markLearned).not.toHaveBeenCalled();
    });

    it('un error no reintentable no se repite', async () => {
      repo.findCandidate.mockRejectedValue(new Error('db'));

      expect(await service.learnWithRetry(ORG, PASSAGE)).toBeNull();
      expect(repo.findCandidate).toHaveBeenCalledTimes(1);
    });
  });

  describe('processChange / onReviewSaved', () => {
    const change = (over: Record<string, unknown> = {}) => ({
      organizationId: ORG,
      passageId: PASSAGE,
      reviewerId: REVIEWER,
      previous: { outcome: null, confirmedUserId: null },
      outcome: 'confirmed' as const,
      confirmedUserId: PERSON,
      ...over,
    });

    it('primera confirmación: aprende, no retira nada', async () => {
      await service.processChange(change());

      expect(repo.retractForPassage).not.toHaveBeenCalled();
      expect(embedAligned).toHaveBeenCalledTimes(1);
    });

    it('corregir de A a B: retira lo de A y aprende para B', async () => {
      const OTHER = 'b0000000-0000-4000-8000-000000000001';
      repo.retractForPassage.mockResolvedValue([
        { id: 'v', photoKey: 'users/a/face/v.jpg' },
      ]);

      await service.processChange(
        change({
          previous: { outcome: 'confirmed', confirmedUserId: PERSON },
          confirmedUserId: OTHER,
        }),
      );

      expect(repo.retractForPassage).toHaveBeenCalledWith(ORG, PASSAGE, PERSON);
      expect(deleteImages).toHaveBeenCalledWith(['users/a/face/v.jpg']);
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.FACE_CAMERA_RETRACT,
          userId: REVIEWER,
          newValue: { passageId: PASSAGE, vectorsRemoved: 1 },
        }),
      );
      expect(embedAligned).toHaveBeenCalledTimes(1);
    });

    it('de confirmado a "no es nadie": retira y no aprende', async () => {
      await service.processChange(
        change({
          previous: { outcome: 'confirmed', confirmedUserId: PERSON },
          outcome: 'unknown',
          confirmedUserId: null,
        }),
      );

      expect(repo.retractForPassage).toHaveBeenCalledWith(ORG, PASSAGE, PERSON);
      expect(embedAligned).not.toHaveBeenCalled();
    });

    it('la misma confirmación de otro revisor no retira (solo reintenta aprender, idempotente)', async () => {
      await service.processChange(
        change({ previous: { outcome: 'confirmed', confirmedUserId: PERSON } }),
      );

      expect(repo.retractForPassage).not.toHaveBeenCalled();
    });

    it('onReviewSaved no lanza aunque todo falle y flush espera la tarea', async () => {
      repo.findCandidate.mockRejectedValue(new Error('db'));

      expect(() => service.onReviewSaved(change())).not.toThrow();
      await expect(service.flush()).resolves.toBeUndefined();
    });
  });

  describe('sweepPending', () => {
    it('retoma las confirmaciones pendientes y corta el lote si el manager sigue caído', async () => {
      repo.findPending.mockResolvedValue([
        { organizationId: ORG, passageId: 'p1' },
        { organizationId: ORG, passageId: 'p2' },
        { organizationId: ORG, passageId: 'p3' },
      ]);
      embedAligned
        .mockResolvedValueOnce(embedded(2))
        .mockRejectedValue(new FaceAnalysisUnavailableError());

      const processed = await service.sweepPending();

      expect(processed).toBe(1);
      expect(repo.findCandidate).toHaveBeenCalledTimes(2);
    });

    it('apagado no consulta; dos barridos a la vez no se pisan', async () => {
      env = { FACE_ENROLLMENT_ENABLED: 'false' };
      expect(await service.sweepPending()).toBe(0);
      expect(repo.findPending).not.toHaveBeenCalled();

      env = {
        FACE_ENROLLMENT_ENABLED: 'true',
        FACE_CAMERA_LEARNING_ENABLED: 'true',
      };
      let release: () => void = () => undefined;
      repo.findPending.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve([]);
          }),
      );
      const first = service.sweepPending();
      expect(await service.sweepPending()).toBe(0);
      release();
      await first;
      expect(repo.findPending).toHaveBeenCalledTimes(1);
    });
  });

  describe('apagado por defecto y versión mínima del consentimiento', () => {
    it('sin FACE_CAMERA_LEARNING_ENABLED (default) NO aprende ni llama al manager', async () => {
      env = { FACE_ENROLLMENT_ENABLED: 'true' };

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'disabled',
      });
      expect(embedAligned).not.toHaveBeenCalled();
    });

    it('con un consentimiento de versión menor a la mínima: se omite antes de gastar un análisis y queda procesado', async () => {
      env.FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION = '2.1';

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'consent_version',
      });
      expect(embedAligned).not.toHaveBeenCalled();
      expect(repo.markLearned).toHaveBeenCalled();
    });

    it('la versión mínima se compara numéricamente (2.10 >= 2.9) y se pasa a la transacción', async () => {
      env.FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION = '2.0';
      repo.findConsentTextVersion.mockResolvedValue('2.10');

      await service.learnFromPassage(ORG, PASSAGE);

      expect(repo.insertLearned.mock.calls[0][0].minConsentVersion).toBe('2.0');
    });

    it('si la transacción dice consent_version, borra lo subido y marca procesada', async () => {
      repo.insertLearned.mockResolvedValue({ kind: 'consent_version' });

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'consent_version',
      });
      expect(deleteImages).toHaveBeenCalled();
      expect(repo.markLearned).toHaveBeenCalled();
    });
  });

  describe('compuerta de identidad', () => {
    const gateRejected = async (candidates: Buffer[]) => {
      embedAligned.mockResolvedValue(
        candidates.map((embedding) => ({
          embedding,
          norm: 20,
          model: 'm',
          derived: [],
        })),
      );
      return service.learnFromPassage(ORG, PASSAGE);
    };

    it('menos de 2 recortes que cumplan: no aprende nada, no sube nada, queda procesado y audita solo conteos', async () => {
      const result = await gateRejected([GOOD, vec(0, 0, 1)]);

      expect(result).toEqual({ kind: 'skipped', reason: 'identity_gate' });
      expect(put).not.toHaveBeenCalled();
      expect(repo.insertLearned).not.toHaveBeenCalled();
      expect(repo.markLearned).toHaveBeenCalled();
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.FACE_CAMERA_LEARN,
          newValue: {
            passageId: PASSAGE,
            outcome: 'rejected',
            reason: 'identity_gate',
            vectorsAdded: 0,
            vectorsEvicted: 0,
            accepted: 1,
            discarded: 1,
            discardedByReason: { below_min_similarity: 1 },
          },
        }),
      );
      expect(JSON.stringify(auditLog.mock.calls[0][0])).not.toContain(PERSON);
      expect(JSON.stringify(auditLog.mock.calls[0][0])).not.toContain(OTHER);
    });

    it('con 3 recortes y uno malo, aprende solo los 2 buenos (sube y guarda únicamente esos)', async () => {
      repo.findBestShots.mockResolvedValue([
        { position: 0, key: 'k0', quality: 0.9 },
        { position: 1, key: 'k1', quality: 0.8 },
        { position: 2, key: 'k2', quality: 0.7 },
      ]);
      repo.insertLearned.mockResolvedValue({
        kind: 'inserted',
        added: 2,
        evicted: [],
      });

      const result = await gateRejected([GOOD, vec(0, 0, 1), GOOD]);

      expect(result).toMatchObject({ kind: 'learned', added: 2 });
      expect(put).toHaveBeenCalledTimes(2);
      const input = repo.insertLearned.mock.calls[0][0] as {
        vectors: Array<{ quality: number }>;
      };
      expect(input.vectors.map((v) => v.quality)).toEqual([0.9, 0.7]);
      expect(auditLog.mock.calls[0][0].newValue).toMatchObject({
        accepted: 2,
        discarded: 1,
        discardedByReason: { below_min_similarity: 1 },
      });
    });

    it('un recorte más parecido a OTRA persona del condominio se descarta (closer_to_other_person)', async () => {
      // 0,9 con la persona, pero 0,95 con la otra.
      const ambiguous = vec(0.5, 0.95);
      const result = await gateRejected([GOOD, ambiguous]);

      expect(result).toEqual({ kind: 'skipped', reason: 'identity_gate' });
      expect(auditLog.mock.calls[0][0].newValue.discardedByReason).toEqual({
        closer_to_other_person: 1,
      });
    });

    it('la similitud mínima es configurable (FACE_CAMERA_LEARNING_MIN_SIMILARITY)', async () => {
      env.FACE_CAMERA_LEARNING_MIN_SIMILARITY = '0.95';

      expect(await gateRejected([GOOD, GOOD])).toEqual({
        kind: 'skipped',
        reason: 'identity_gate',
      });
    });

    it('un vector de otro modelo se descarta (model_mismatch)', async () => {
      embedAligned.mockResolvedValue([
        { embedding: GOOD, norm: 20, model: 'otro', derived: [] },
        { embedding: GOOD, norm: 20, model: 'otro', derived: [] },
      ]);

      expect(await service.learnFromPassage(ORG, PASSAGE)).toEqual({
        kind: 'skipped',
        reason: 'identity_gate',
      });
      expect(auditLog.mock.calls[0][0].newValue.discardedByReason).toEqual({
        model_mismatch: 2,
      });
    });

    it('compara con las OTRAS personas del condominio (consulta sin filtro de usuario) y excluye a la confirmada', async () => {
      await service.learnFromPassage(ORG, PASSAGE);

      const calls = repo.execute.mock.calls as Array<[string, unknown[]]>;
      expect(calls.some(([, params]) => params[3] === null)).toBe(true);
      expect(
        calls.some(
          ([, params]) =>
            Array.isArray(params[3]) && (params[3] as string[])[0] === PERSON,
        ),
      ).toBe(true);
    });
  });

  describe('retiro administrativo', () => {
    it('retira todos o uno, borra los recortes de R2 y devuelve el conteo', async () => {
      repo.retractCameraVectors.mockResolvedValue([
        { id: 'v1', photoKey: 'users/a/face/v1.jpg' },
        { id: 'v2', photoKey: 'users/a/face/v2.jpg' },
      ]);

      expect(await service.retractCameraVectors(ORG, PERSON, null)).toBe(2);
      expect(repo.retractCameraVectors).toHaveBeenCalledWith(ORG, PERSON, null);
      expect(deleteImages).toHaveBeenCalledWith([
        'users/a/face/v1.jpg',
        'users/a/face/v2.jpg',
      ]);

      repo.retractCameraVectors.mockResolvedValue([]);
      expect(await service.retractCameraVectors(ORG, PERSON, 'v9')).toBe(0);
      expect(repo.retractCameraVectors).toHaveBeenLastCalledWith(
        ORG,
        PERSON,
        'v9',
      );
    });

    it('lista los vectores de la persona acotados al condominio', async () => {
      repo.listCameraVectors.mockResolvedValue([{ id: 'v1' }]);

      expect(await service.listCameraVectors(ORG, PERSON)).toEqual([
        { id: 'v1' },
      ]);
      expect(repo.listCameraVectors).toHaveBeenCalledWith(ORG, PERSON);
    });
  });
});
