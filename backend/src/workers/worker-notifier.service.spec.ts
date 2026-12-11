import type { LogsService } from '../logs/logs.service';
import { WorkerNotifierService } from './worker-notifier.service';

const post = jest.fn<Promise<unknown>, unknown[]>();

jest.mock('axios', () => ({
  __esModule: true,
  default: { post: (...args: unknown[]) => post(...args) },
}));

const RTSP = 'rtsp://vigilia-vision:s3cr3t@mediamtx:8554/porton';
const SUB = 'rtsp://vigilia-vision:s3cr3t@mediamtx:8554/porton__sub';

describe('WorkerNotifierService.registerCamera', () => {
  const previous = process.env.WORKER_MANAGER_URL;
  let logs: { logWorkerAPI: jest.Mock };
  let notifier: WorkerNotifierService;

  beforeAll(() => {
    process.env.WORKER_MANAGER_URL = 'http://lpr:8000/';
  });

  afterAll(() => {
    if (previous === undefined) delete process.env.WORKER_MANAGER_URL;
    else process.env.WORKER_MANAGER_URL = previous;
  });

  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ status: 200, data: {} });
    logs = { logWorkerAPI: jest.fn().mockResolvedValue(undefined) };
    notifier = new WorkerNotifierService(logs as unknown as LogsService);
  });

  it('sin subRtspUrl: el payload no lleva el campo (contrato anterior intacto)', async () => {
    await notifier.registerCamera('cam-1', RTSP, 'porton');

    const [url, payload] = post.mock.calls[0];
    expect(url).toBe('http://lpr:8000/register-camera');
    expect(payload).toEqual({
      cameraId: 'cam-1',
      rtspUrl: RTSP,
      mountPath: 'porton',
    });
    expect(payload).not.toHaveProperty('subRtspUrl');
  });

  it('con subRtspUrl: lo manda junto al resto', async () => {
    await notifier.registerCamera('cam-1', RTSP, 'porton', undefined, SUB);

    expect(post.mock.calls[0][1]).toEqual({
      cameraId: 'cam-1',
      rtspUrl: RTSP,
      mountPath: 'porton',
      subRtspUrl: SUB,
    });
  });

  it('Guardián: modo guardia y sin sub', async () => {
    await notifier.registerCamera('cam-1_guardia', RTSP, 'porton', 'guardia');

    expect(post.mock.calls[0][1]).toEqual({
      cameraId: 'cam-1_guardia',
      rtspUrl: RTSP,
      mountPath: 'porton',
      mode: 'guardia',
    });
  });

  it('las URLs (con credenciales) nunca llegan a los logs de auditoría, ni en éxito ni en error', async () => {
    await notifier.registerCamera('cam-1', RTSP, 'porton', undefined, SUB);
    post.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await notifier.registerCamera('cam-1', RTSP, 'porton', undefined, SUB);

    expect(logs.logWorkerAPI).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logs.logWorkerAPI.mock.calls)).not.toContain(
      's3cr3t',
    );
  });
});
