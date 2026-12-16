import { BadRequestException, Logger } from '@nestjs/common';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import {
  assertCoherentIdentity,
  FaceIdentificationRecorder,
} from './face-identification.recorder';
import type { FaceIdentificationRepository } from './face-identification.repository';

const U1 = 'a0000000-0000-4000-8000-000000000001';
const U2 = 'a0000000-0000-4000-8000-000000000002';

const GOOD_NUMBERS = {
  score: 0.62,
  margin: 0.2,
  votes: 5,
  frames: 7,
  threshold: 0.4,
  minMargin: 0.05,
};

describe('assertCoherentIdentity', () => {
  it.each([
    ['identificado coherente', U1, U1, 'identified'],
    ['identificado sin candidato (tolerado)', U1, null, 'identified'],
    ['no identificado sin nadie', null, null, 'low_score'],
    [
      'no identificado con candidato: se descarta, no es error',
      null,
      U2,
      'low_score',
    ],
    ['galería vacía con candidato: se descarta', null, U2, 'empty_gallery'],
  ])('acepta %s', (_n, userId, candidateUserId, reason) => {
    expect(() =>
      assertCoherentIdentity({
        userId,
        candidateUserId,
        reason,
        ...GOOD_NUMBERS,
      }),
    ).not.toThrow();
  });

  it.each([
    ['userId con un motivo que no es identified', U1, U1, 'low_score'],
    ['userId con motivo no_majority', U1, null, 'no_majority'],
    ['identified sin userId', null, null, 'identified'],
    ['identified con candidato distinto de userId', U1, U2, 'identified'],
    ['identified sin userId pero con candidato', null, U2, 'identified'],
  ])('rechaza (400) %s', (_n, userId, candidateUserId, reason) => {
    expect(() =>
      assertCoherentIdentity({
        userId,
        candidateUserId,
        reason,
        ...GOOD_NUMBERS,
      }),
    ).toThrow(BadRequestException);
  });
});

describe('assertCoherentIdentity: números de un identificado', () => {
  const check = (numbers: Record<string, number | null>) =>
    assertCoherentIdentity({
      userId: U1,
      candidateUserId: U1,
      reason: 'identified',
      ...GOOD_NUMBERS,
      ...numbers,
    });

  it('acepta el límite exacto y el redondeo a 4 decimales del worker (tolerancia 1e-4)', () => {
    expect(() => check({ score: 0.4, margin: 0.05 })).not.toThrow();
    expect(() => check({ score: 0.39995, margin: 0.04995 })).not.toThrow();
    expect(() => check({ votes: 4, frames: 7 })).not.toThrow();
    expect(() => check({ votes: 1, frames: 1 })).not.toThrow();
  });

  it.each([
    ['score bajo el umbral', { score: 0.39 }],
    ['margin bajo el mínimo', { margin: 0.04 }],
    ['score nulo', { score: null }],
    ['margin nulo', { margin: null }],
    ['votes 0', { votes: 0, frames: 0 }],
    ['votes mayor que frames', { votes: 8, frames: 7 }],
    ['votes sin mayoría estricta', { votes: 3, frames: 6 }],
  ])('rechaza (400) %s', (_n, numbers) => {
    expect(() => check(numbers)).toThrow(BadRequestException);
  });

  it('la mayoría de votos solo se exige con aggregation vote o ausente; con topk/mean basta 1 <= votes <= frames', () => {
    const withAggregation = (aggregation: string | null | undefined) =>
      assertCoherentIdentity({
        userId: U1,
        candidateUserId: U1,
        reason: 'identified',
        ...GOOD_NUMBERS,
        votes: 2,
        frames: 5,
        aggregation,
      });

    expect(() => withAggregation('topk')).not.toThrow();
    expect(() => withAggregation('mean')).not.toThrow();
    expect(() => withAggregation('vote')).toThrow(BadRequestException);
    expect(() => withAggregation(null)).toThrow(BadRequestException);
    expect(() => withAggregation(undefined)).toThrow(BadRequestException);
    // Con topk/mean siguen valiendo el resto de las reglas.
    expect(() =>
      assertCoherentIdentity({
        userId: U1,
        candidateUserId: U1,
        reason: 'identified',
        ...GOOD_NUMBERS,
        votes: 6,
        frames: 5,
        aggregation: 'topk',
      }),
    ).toThrow(BadRequestException);
  });

  it('un no identificado no se valida contra el umbral', () => {
    expect(() =>
      assertCoherentIdentity({
        userId: null,
        candidateUserId: null,
        reason: 'low_score',
        score: 0.1,
        margin: null,
        votes: 0,
        frames: 3,
        threshold: 0.4,
        minMargin: 0.05,
      }),
    ).not.toThrow();
  });
});

describe('FaceIdentificationRecorder', () => {
  const identity = {
    userId: null,
    score: 0.2,
    margin: null,
    votes: 0,
    frames: 3,
    reason: 'low_score' as const,
    model: 'm',
    galleryVersion: 'v',
    threshold: 0.4,
    minMargin: 0.05,
  };

  it('guarda con la versión vigente del texto y responde true', async () => {
    const record = jest.fn().mockResolvedValue(true);
    const recorder = new FaceIdentificationRecorder({
      record,
    } as unknown as FaceIdentificationRepository);

    await expect(
      recorder.record('org', 'passage', 'cam', identity),
    ).resolves.toBe(true);
    expect(record).toHaveBeenCalledWith(
      'org',
      'passage',
      'cam',
      identity,
      BIOMETRIC_CONSENT_TEXT_VERSION,
    );
  });

  it('si quien se identificó ya no está registrado el repositorio no guarda nada y el recorder responde false', async () => {
    const recorder = new FaceIdentificationRecorder({
      record: jest.fn().mockResolvedValue(false),
    } as unknown as FaceIdentificationRepository);

    await expect(
      recorder.record('org', 'passage', 'cam', identity),
    ).resolves.toBe(false);
  });

  it('un fallo NO lanza (el paso ya está guardado) y el log no lleva ids ni puntajes', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const recorder = new FaceIdentificationRecorder({
      record: jest.fn().mockRejectedValue(new Error(`boom ${U1} 0.2`)),
    } as unknown as FaceIdentificationRepository);

    await expect(
      recorder.record('org', 'passage', 'cam', identity),
    ).resolves.toBe(false);
    const logged = String(warn.mock.calls[0]?.[0]);
    expect(logged).not.toContain(U1);
    expect(logged).not.toContain('0.2');
    warn.mockRestore();
  });
});
