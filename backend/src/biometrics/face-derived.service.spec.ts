/* eslint-disable @typescript-eslint/no-unsafe-member-access -- los dobles de jest.fn() devuelven any en mock.calls */
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import type { MediaService } from '../storage/media.service';
import { fakeJpeg, unitEmbedding } from '../test-utils/face-fixtures';
import {
  FaceAnalysisImageError,
  FaceAnalysisUnavailableError,
} from '../workers/face-analysis';
import type { WorkerNotifierService } from '../workers/worker-notifier.service';
import { MAX_DERIVED_PER_PERSON } from './biometrics.constants';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import type { FaceDerivedRepository } from './face-derived.repository';
import { FaceDerivedService, pickRoundRobin } from './face-derived.service';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const U1 = 'a0000000-0000-4000-8000-000000000001';
const U2 = 'a0000000-0000-4000-8000-000000000002';
const U3 = 'a0000000-0000-4000-8000-000000000003';

describe('pickRoundRobin', () => {
  it('reparte de a uno por grupo para conservar la variedad', () => {
    expect(pickRoundRobin([[1, 2, 3], [4], [5, 6]], 4)).toEqual([1, 4, 5, 2]);
    expect(
      pickRoundRobin(
        [
          [1, 2],
          [3, 4],
        ],
        10,
      ),
    ).toEqual([1, 3, 2, 4]);
    expect(pickRoundRobin([], 3)).toEqual([]);
    expect(pickRoundRobin([[1, 2]], 0)).toEqual([]);
  });
});

describe('FaceDerivedService', () => {
  let env: Record<string, string | undefined>;
  let repo: Record<string, jest.Mock>;
  let embedAligned: jest.Mock;
  let service: FaceDerivedService;

  const selfies = ['front', 'left', 'right'].map((pose, i) => ({
    id: `s${i}`,
    pose,
    photoKey: `users/u/face/${i}.jpg`,
    quality: 0.8,
  }));
  const withDerived = (perCrop: number) =>
    selfies.map((_s, i) => ({
      embedding: unitEmbedding(i + 1),
      norm: 20,
      model: 'm',
      derived: Array.from({ length: perCrop }, (_, j) => ({
        embedding: unitEmbedding(100 + i * 10 + j),
        norm: null,
        kind: null,
      })),
    }));

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    env = {
      FACE_ENROLLMENT_ENABLED: 'true',
      FACE_GALLERY_DERIVED_ENABLED: 'true',
    };
    const config = {
      get: (name: string) => env[name],
    } as unknown as ConfigService;
    repo = {
      isRegistered: jest.fn().mockResolvedValue(true),
      listSelfieSources: jest.fn().mockResolvedValue(selfies),
      replaceDerived: jest
        .fn()
        .mockImplementation((input: { vectors: unknown[] }) =>
          Promise.resolve({
            kind: 'replaced',
            inserted: input.vectors.length,
            removed: 0,
          }),
        ),
      listRegisteredUserIds: jest.fn().mockResolvedValue([U1, U2]),
    };
    embedAligned = jest.fn().mockResolvedValue(withDerived(2));
    service = new FaceDerivedService(
      repo as unknown as FaceDerivedRepository,
      config,
      { embedAligned } as unknown as WorkerNotifierService,
      {
        readImage: jest.fn().mockImplementation(() =>
          Promise.resolve({
            stream: Readable.from([fakeJpeg(300)]),
            contentType: 'image/jpeg',
            contentLength: 300,
          }),
        ),
      } as unknown as MediaService,
      new FaceAnalysisLimiter(config),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('APAGADO por defecto: sin el interruptor no hace nada y no llama al manager', async () => {
    env = { FACE_ENROLLMENT_ENABLED: 'true' };

    expect(service.isEnabled()).toBe(false);
    expect(await service.regenerateForUser(U1, ORG)).toEqual({
      kind: 'skipped',
      reason: 'disabled',
    });
    expect(embedAligned).not.toHaveBeenCalled();
    expect(repo.replaceDerived).not.toHaveBeenCalled();
  });

  it('no existe disparo automático (solo el job manual)', () => {
    expect(
      (service as unknown as Record<string, unknown>).scheduleRegeneration,
    ).toBeUndefined();
  });

  it('genera con degrade true, guarda cada derivado con la pose y calidad de su selfie y pasa las selfies calculadas', async () => {
    const result = await service.regenerateForUser(U1, ORG);

    expect(result).toEqual({ kind: 'generated', vectors: 6 });
    expect(embedAligned).toHaveBeenCalledWith(
      [expect.any(Buffer), expect.any(Buffer), expect.any(Buffer)],
      true,
    );
    const input = repo.replaceDerived.mock.calls[0][0] as {
      expectedSelfieIds: string[];
      vectors: Array<{ pose: string; quality: number; model: string }>;
    };
    expect(input.expectedSelfieIds).toEqual(['s0', 's1', 's2']);
    expect(input.vectors.map((v) => v.pose)).toEqual([
      'front',
      'left',
      'right',
      'front',
      'left',
      'right',
    ]);
    expect(
      input.vectors.every((v) => v.quality === 0.8 && v.model === 'm'),
    ).toBe(true);
  });

  it(`recorta a ${MAX_DERIVED_PER_PERSON} por persona repartido entre selfies`, async () => {
    embedAligned.mockResolvedValue(withDerived(16));

    const result = await service.regenerateForUser(U1, ORG);

    expect(result).toEqual({
      kind: 'generated',
      vectors: MAX_DERIVED_PER_PERSON,
    });
  });

  it('persona no registrada o sin recortes: omitida; respuesta inválida del manager: omitida; manager caído: lanza', async () => {
    repo.isRegistered.mockResolvedValueOnce(false);
    expect(await service.regenerateForUser(U1, ORG)).toEqual({
      kind: 'skipped',
      reason: 'not_registered',
    });
    repo.listSelfieSources.mockResolvedValueOnce([]);
    expect(await service.regenerateForUser(U1, ORG)).toEqual({
      kind: 'skipped',
      reason: 'no_crops',
    });
    embedAligned.mockRejectedValueOnce(new FaceAnalysisImageError(400));
    expect(await service.regenerateForUser(U1, ORG)).toEqual({
      kind: 'skipped',
      reason: 'invalid_response',
    });
    embedAligned.mockRejectedValueOnce(new FaceAnalysisUnavailableError());
    await expect(service.regenerateForUser(U1, ORG)).rejects.toBeInstanceOf(
      FaceAnalysisUnavailableError,
    );
  });

  it('si las selfies cambiaron mientras se calculaba, la transacción lo informa y no se guarda', async () => {
    repo.replaceDerived.mockResolvedValue({ kind: 'stale' });

    expect(await service.regenerateForUser(U1, ORG)).toEqual({
      kind: 'skipped',
      reason: 'stale',
    });
  });

  describe('job por condominio', () => {
    it('recorre la página, cuenta resultados y avisa desde dónde seguir', async () => {
      repo.listRegisteredUserIds.mockResolvedValue([U1, U2, U3]);
      repo.isRegistered
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      const result = await service.regenerateForOrganization(ORG, null, 2);

      expect(repo.listRegisteredUserIds).toHaveBeenCalledWith(
        ORG,
        expect.any(String),
        null,
        3,
      );
      expect(result).toEqual({
        processed: 2,
        generated: 1,
        vectors: 6,
        skipped: 1,
        failed: 0,
        nextAfterUserId: U2,
      });
    });

    it('sin más personas nextAfterUserId es null; el límite se acota a 1..50', async () => {
      const done = await service.regenerateForOrganization(ORG, U1, 10_000);

      expect(done.nextAfterUserId).toBeNull();
      expect(repo.listRegisteredUserIds).toHaveBeenCalledWith(
        ORG,
        expect.any(String),
        U1,
        51,
      );
    });

    it('si el manager no responde corta el lote y devuelve desde dónde seguir', async () => {
      repo.listRegisteredUserIds.mockResolvedValue([U1, U2, U3]);
      embedAligned.mockRejectedValue(new FaceAnalysisUnavailableError());

      const result = await service.regenerateForOrganization(ORG, null, 3);

      expect(result).toMatchObject({
        processed: 1,
        failed: 1,
        nextAfterUserId: U1,
      });
      expect(embedAligned).toHaveBeenCalledTimes(1);
    });
  });
});
