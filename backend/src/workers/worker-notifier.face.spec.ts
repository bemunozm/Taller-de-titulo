import axios from 'axios';
import type { LogsService } from '../logs/logs.service';
import {
  acceptedAnalysisBody,
  fakeJpeg,
  rejectedAnalysisBody,
} from '../test-utils/face-fixtures';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
} from './face-analysis';
import { WorkerNotifierService } from './worker-notifier.service';

jest.mock('axios');
// eslint-disable-next-line @typescript-eslint/unbound-method -- axios.post es un mock sin this
const post = jest.mocked(axios.post);
(axios as unknown as { isAxiosError: (e: unknown) => boolean }).isAxiosError = (
  error: unknown,
) => typeof error === 'object' && error !== null && 'isAxiosError' in error;

const ENV = { ...process.env };

function build(env: Record<string, string | undefined> = {}) {
  process.env = {
    ...ENV,
    WORKER_MANAGER_URL: 'http://lpr:8000/',
    WORKER_MANAGER_SECRET: 'secreto-de-prueba-con-largo-suficiente',
    ...env,
  };
  const logsService = { logWorkerAPI: jest.fn() };
  const service = new WorkerNotifierService(
    logsService as unknown as LogsService,
  );
  return { service, logsService };
}

afterEach(() => {
  process.env = { ...ENV };
  jest.resetAllMocks();
});

describe('WorkerNotifierService.analyzeFace', () => {
  const image = fakeJpeg(2000);

  it('envía imagen en base64 y pose esperada al manager con el Bearer y devuelve el análisis validado', async () => {
    post.mockResolvedValue({ status: 200, data: acceptedAnalysisBody() });
    const { service } = build();

    const analysis = await service.analyzeFace(image, 'front');

    expect(analysis.accepted).toBe(true);
    expect(analysis.embedding).toHaveLength(2048);
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body, config] = post.mock.calls[0];
    expect(url).toBe('http://lpr:8000/face/analyze');
    expect(body).toEqual({
      image_b64: image.toString('base64'),
      expected_pose: 'front',
    });
    expect(config?.headers).toMatchObject({
      Authorization: 'Bearer secreto-de-prueba-con-largo-suficiente',
    });
  });

  it('timeout propio: WORKER_FACE_TIMEOUT_MS, 30000 por defecto, independiente de WORKER_MANAGER_TIMEOUT', async () => {
    post.mockResolvedValue({ status: 200, data: acceptedAnalysisBody() });

    await build({ WORKER_MANAGER_TIMEOUT: '1500' }).service.analyzeFace(
      image,
      'front',
    );
    expect(post.mock.calls[0][2]?.timeout).toBe(30_000);

    await build({ WORKER_FACE_TIMEOUT_MS: '7000' }).service.analyzeFace(
      image,
      'left',
    );
    expect(post.mock.calls[1][2]?.timeout).toBe(7_000);
  });

  it('no sigue redirecciones ni usa el proxy del entorno (la foto y el secreto no viajan a otro destino)', async () => {
    post.mockResolvedValue({ status: 200, data: acceptedAnalysisBody() });
    await build().service.analyzeFace(image, 'front');
    expect(post.mock.calls[0][2]).toMatchObject({
      maxRedirects: 0,
      proxy: false,
    });
  });

  it('una redirección (3xx) del manager es no disponible, no se sigue', async () => {
    post.mockResolvedValue({ status: 302, data: '' });
    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisUnavailableError);
  });

  it('429 del manager (face analysis busy): ocupado y reintentable, no una caída', async () => {
    post.mockResolvedValue({
      status: 429,
      data: { detail: 'face analysis busy' },
    });
    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisBusyError);
  });

  it('503 con detalle «busy» (espera vencida) también es ocupado; otro 503 es no disponible', async () => {
    post.mockResolvedValueOnce({
      status: 503,
      data: { detail: 'face analysis busy' },
    });
    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisBusyError);
    // The manager's real wording when the turn or the request budget runs out.
    post.mockResolvedValueOnce({
      status: 503,
      data: { detail: 'face analysis timed out' },
    });
    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisBusyError);
    post.mockResolvedValueOnce({
      status: 503,
      data: { detail: 'face models unavailable' },
    });
    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisUnavailableError);
  });

  it('una foto rechazada se devuelve (no es un error)', async () => {
    post.mockResolvedValue({
      status: 200,
      data: rejectedAnalysisBody('blurry'),
    });

    await expect(
      build().service.analyzeFace(image, 'front'),
    ).resolves.toMatchObject({
      accepted: false,
      reason: 'blurry',
      embedding: null,
    });
  });

  it('sin WORKER_MANAGER_URL: no disponible, sin llamar', async () => {
    const { service } = build({ WORKER_MANAGER_URL: '' });

    await expect(service.analyzeFace(image, 'front')).rejects.toBeInstanceOf(
      FaceAnalysisUnavailableError,
    );
    expect(post).not.toHaveBeenCalled();
  });

  it.each([400, 413])(
    'el manager responde %i: imagen rechazada',
    async (status) => {
      post.mockResolvedValue({ status, data: { detail: 'x' } });

      const error = await build()
        .service.analyzeFace(image, 'front')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FaceAnalysisImageError);
      expect((error as FaceAnalysisImageError).status).toBe(status);
    },
  );

  it.each([401, 403, 500, 502, 503])(
    'el manager responde %i: no disponible',
    async (status) => {
      post.mockResolvedValue({ status, data: {} });

      await expect(
        build().service.analyzeFace(image, 'front'),
      ).rejects.toBeInstanceOf(FaceAnalysisUnavailableError);
    },
  );

  it('timeout o red caída: no disponible (el error de axios no se propaga)', async () => {
    post.mockRejectedValue(
      Object.assign(new Error('timeout of 20000ms exceeded'), {
        isAxiosError: true,
        code: 'ECONNABORTED',
      }),
    );

    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisUnavailableError);
  });

  it('respuesta mal formada: error de respuesta inválida', async () => {
    post.mockResolvedValue({ status: 200, data: { accepted: true } });

    await expect(
      build().service.analyzeFace(image, 'front'),
    ).rejects.toBeInstanceOf(FaceAnalysisInvalidResponseError);
  });

  it('nunca registra la imagen, el vector ni el recorte (ni en logs ni en system_logs), ni en éxito ni en error', async () => {
    const logged: string[] = [];
    const body = acceptedAnalysisBody();
    const { service, logsService } = build();
    const nestLogger = (
      service as unknown as { logger: Record<string, jest.Mock> }
    ).logger;
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose']) {
      nestLogger[method] = jest.fn((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }

    post.mockResolvedValueOnce({ status: 200, data: body });
    await service.analyzeFace(image, 'front');
    post.mockResolvedValueOnce({ status: 503, data: {} });
    await service.analyzeFace(image, 'front').catch(() => undefined);
    post.mockRejectedValueOnce(
      Object.assign(new Error(`falló con ${image.toString('base64')}`), {
        isAxiosError: true,
        code: 'ECONNRESET',
        config: {
          data: JSON.stringify({ image_b64: image.toString('base64') }),
        },
      }),
    );
    await service.analyzeFace(image, 'front').catch(() => undefined);

    expect(logged.length).toBeGreaterThan(0);
    const everything =
      logged.join('\n') + JSON.stringify(logsService.logWorkerAPI.mock.calls);
    expect(everything).not.toContain(image.toString('base64').slice(0, 60));
    expect(everything).not.toContain(String(body.embedding_b64).slice(0, 60));
    expect(everything).not.toContain(
      String(body.aligned_jpeg_b64).slice(0, 60),
    );
    expect(logsService.logWorkerAPI).not.toHaveBeenCalled();
  });

  it('no cambia el comportamiento de los métodos existentes: sin URL, registerCamera no llama', async () => {
    const { service } = build({ WORKER_MANAGER_URL: '' });

    await service.registerCamera('cam-1', 'rtsp://x');

    expect(post).not.toHaveBeenCalled();
  });
});
