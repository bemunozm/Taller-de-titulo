import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { WorkerNotifierService } from '../workers/worker-notifier.service';
import { CameraStatusService } from './camera-status.service';
import type { Camera } from './entities/camera.entity';
import { VisionFleetMonitor } from './vision-fleet-monitor.service';

jest.mock('../utils/crypto.util', () => ({
  decryptString: () => 'rtsp://origin/stream',
}));

describe('VisionFleetMonitor', () => {
  let health: unknown;
  let cameras: Partial<Camera>[];
  let register: jest.Mock;
  let warn: jest.SpyInstance;
  let monitor: VisionFleetMonitor;
  let status: CameraStatusService;

  const healthy = (details: Record<string, unknown>) => ({
    ok: true,
    status: 'running',
    details,
  });
  const run = async (times: number) => {
    for (let i = 0; i < times; i += 1) {
      status.invalidate();
      await monitor.check();
    }
  };

  beforeEach(() => {
    cameras = [
      {
        id: 'cam-1',
        mountPath: 'porton',
        enableLpr: true,
        enableGuardian: true,
        encryptedSourceUrl: 'x',
      },
    ];
    register = jest.fn().mockResolvedValue(undefined);
    const repository = {
      find: jest.fn(() => Promise.resolve(cameras)),
    } as unknown as Repository<Camera>;
    const notifier = {
      getHealth: jest.fn(() => Promise.resolve(health)),
      registerCamera: register,
    } as unknown as WorkerNotifierService;
    status = new CameraStatusService(
      repository,
      {
        listPathReadiness: jest.fn().mockResolvedValue(new Map()),
      } as never,
      notifier,
    );
    monitor = new VisionFleetMonitor(repository, status, notifier);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('sin reconciliar: avisa una sola vez y empuja las cámaras faltantes', async () => {
    health = healthy({ workers: [], running_workers: 0, reconciled: false });

    await run(1);
    expect(warn).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();

    await run(3);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(register.mock.calls.slice(0, 2)).toEqual([
      ['cam-1', 'rtsp://origin/stream', 'porton', undefined, undefined],
      ['cam-1_guardia', 'rtsp://origin/stream', 'porton', 'guardia'],
    ]);
  });

  it('manager viejo sin `reconciled` y sin workers: también avisa', async () => {
    health = healthy({ workers: [] });
    await run(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('no empuja (ni revive) las cámaras que el manager ya tiene', async () => {
    health = healthy({
      reconciled: false,
      workers: [
        { cameraId: 'cam-1', status: 'failed' },
        { cameraId: 'cam-1_guardia', status: 'running' },
      ],
    });
    await run(3);
    expect(register).not.toHaveBeenCalled();
  });

  it('flota sana, manager viejo con workers o sin respuesta: silencio', async () => {
    health = healthy({ workers: [{ cameraId: 'cam-1', status: 'running' }] });
    await run(3);
    health = { ok: false, status: 'stopped' };
    await run(3);
    expect(warn).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('sin cámaras con análisis, cero workers es normal', async () => {
    cameras = [];
    health = healthy({ workers: [], reconciled: true });
    await run(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('tras recuperarse, una nueva caída vuelve a avisar', async () => {
    const down = healthy({ workers: [], reconciled: false });
    health = down;
    await run(2);
    health = healthy({
      workers: [{ cameraId: 'cam-1', status: 'running' }],
      reconciled: true,
    });
    await run(1);
    health = down;
    await run(2);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
