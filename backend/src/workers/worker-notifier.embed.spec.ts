import axios from 'axios';
import type { LogsService } from '../logs/logs.service';
import { fakeJpeg, unitEmbedding } from '../test-utils/face-fixtures';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
  parseEmbedAligned,
} from './face-analysis';
import { WorkerNotifierService } from './worker-notifier.service';

jest.mock('axios');
// eslint-disable-next-line @typescript-eslint/unbound-method -- axios.post es un mock sin this
const post = jest.mocked(axios.post);
(axios as unknown as { isAxiosError: (e: unknown) => boolean }).isAxiosError = (
  error: unknown,
) => typeof error === 'object' && error !== null && 'isAxiosError' in error;

const ENV = { ...process.env };
const b64 = (seed: number) => unitEmbedding(seed).toString('base64');
const result = (seed: number, extra: Record<string, unknown> = {}) => ({
  embedding_b64: b64(seed),
  norm: 21.5,
  model: 'm',
  derived: [],
  ...extra,
});

function build() {
  process.env = {
    ...ENV,
    WORKER_MANAGER_URL: 'http://lpr:8000/',
    WORKER_MANAGER_SECRET: 'secreto-de-prueba-con-largo-suficiente',
  };
  return new WorkerNotifierService({
    logWorkerAPI: jest.fn(),
  } as unknown as LogsService);
}

afterEach(() => {
  process.env = { ...ENV };
  jest.resetAllMocks();
});

describe('WorkerNotifierService.embedAligned', () => {
  const crops = [fakeJpeg(300), fakeJpeg(310)];

  it('POST /face/embed-aligned con el Bearer, los recortes en base64 y degrade; devuelve los vectores validados', async () => {
    post.mockResolvedValue({
      status: 200,
      data: { results: [result(1), result(2)] },
    });

    const out = await build().embedAligned(crops, false);

    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ norm: 21.5, model: 'm', derived: [] });
    expect(out[0].embedding).toEqual(unitEmbedding(1));
    const [url, body, config] = post.mock.calls[0];
    expect(url).toBe('http://lpr:8000/face/embed-aligned');
    expect(body).toEqual({
      crops_b64: crops.map((c) => c.toString('base64')),
      degrade: false,
    });
    expect(config).toMatchObject({
      headers: {
        Authorization: 'Bearer secreto-de-prueba-con-largo-suficiente',
      },
      maxRedirects: 0,
      proxy: false,
    });
  });

  it('con degrade acepta derivados como texto u objeto { embedding_b64, norm, kind }', async () => {
    post.mockResolvedValue({
      status: 200,
      data: {
        results: [
          result(1, {
            derived: [
              b64(3),
              { embedding_b64: b64(4), norm: 9, kind: 'blur' },
              { embedding_b64: b64(5), variant: 'lowres' },
            ],
          }),
        ],
      },
    });

    const [first] = await build().embedAligned([crops[0]], true);

    expect(first.derived.map((d) => [d.norm, d.kind])).toEqual([
      [null, null],
      [9, 'blur'],
      [null, 'lowres'],
    ]);
    expect((post.mock.calls[0][1] as { degrade: boolean }).degrade).toBe(true);
  });

  it('0 o más de 10 recortes: error de imagen sin llamar al manager', async () => {
    const service = build();
    await expect(service.embedAligned([], false)).rejects.toBeInstanceOf(
      FaceAnalysisImageError,
    );
    await expect(
      service.embedAligned(
        Array.from({ length: 11 }, () => crops[0]),
        false,
      ),
    ).rejects.toBeInstanceOf(FaceAnalysisImageError);
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    [400, FaceAnalysisImageError],
    [413, FaceAnalysisImageError],
    [429, FaceAnalysisBusyError],
    [401, FaceAnalysisUnavailableError],
    [503, FaceAnalysisUnavailableError],
    [500, FaceAnalysisUnavailableError],
  ])('manager %i -> error tipado', async (status, errorType) => {
    post.mockResolvedValue({ status, data: {} });
    await expect(build().embedAligned(crops, false)).rejects.toBeInstanceOf(
      errorType,
    );
  });

  it('503 «busy» es reintentable; la red caída es servicio no disponible', async () => {
    post.mockResolvedValueOnce({
      status: 503,
      data: { detail: 'face analysis busy' },
    });
    await expect(build().embedAligned(crops, false)).rejects.toBeInstanceOf(
      FaceAnalysisBusyError,
    );
    post.mockRejectedValueOnce({ isAxiosError: true, code: 'ECONNABORTED' });
    await expect(build().embedAligned(crops, false)).rejects.toBeInstanceOf(
      FaceAnalysisUnavailableError,
    );
  });

  it('sin WORKER_MANAGER_URL: no disponible', async () => {
    const service = build();
    delete process.env.WORKER_MANAGER_URL;
    const bare = new WorkerNotifierService({
      logWorkerAPI: jest.fn(),
    } as unknown as LogsService);
    await expect(bare.embedAligned(crops, false)).rejects.toBeInstanceOf(
      FaceAnalysisUnavailableError,
    );
    expect(service).toBeDefined();
  });
});

describe('parseEmbedAligned', () => {
  const bad =
    (data: unknown, n = 1) =>
    () =>
      parseEmbedAligned(data, n);

  it.each([
    ['sin results', {}],
    ['results no es lista', { results: 'x' }],
    ['un resultado de menos', { results: [] }],
    ['un resultado de más', { results: [result(1), result(2)] }],
    ['resultado no objeto', { results: [1] }],
    ['sin model', { results: [result(1, { model: '' })] }],
    ['model larguísimo', { results: [result(1, { model: 'x'.repeat(65) })] }],
    [
      'vector corto',
      {
        results: [
          result(1, { embedding_b64: Buffer.alloc(100).toString('base64') }),
        ],
      },
    ],
    [
      'vector sin normalizar',
      {
        results: [
          result(1, {
            embedding_b64: Buffer.alloc(2048, 1).toString('base64'),
          }),
        ],
      },
    ],
    ['norm no numérica', { results: [result(1, { norm: 'x' })] }],
    ['derived no es lista', { results: [result(1, { derived: 'x' })] }],
    [
      'demasiados derivados',
      {
        results: [
          result(1, { derived: Array.from({ length: 17 }, () => b64(2)) }),
        ],
      },
    ],
    ['derivado inválido', { results: [result(1, { derived: [7] })] }],
  ])('rechaza %s', (_name, data) => {
    expect(bad(data)).toThrow(FaceAnalysisInvalidResponseError);
  });

  it('sin derived equivale a lista vacía; norm ausente es null', () => {
    const rest: Record<string, unknown> = result(1);
    delete rest.derived;
    delete rest.norm;
    const [out] = parseEmbedAligned({ results: [rest] }, 1);
    expect(out.derived).toEqual([]);
    expect(out.norm).toBeNull();
  });

  it('el error nunca repite el vector', () => {
    try {
      parseEmbedAligned({ results: [result(1, { embedding_b64: 'AAAA' })] }, 1);
      fail('debía lanzar');
    } catch (error) {
      expect((error as Error).message).not.toContain('AAAA');
    }
  });
});
