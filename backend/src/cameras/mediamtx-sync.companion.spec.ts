import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { Camera } from './entities/camera.entity';
import { MediamtxSyncService } from './mediamtx-sync.service';
import type {
  MediamtxHealth,
  MediamtxService,
} from '../mediamtx/mediamtx.service';
import { encryptString } from '../utils/crypto.util';

const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SOURCE_HD = 'rtsp://admin:Sup3rSecreta@10.0.0.1/a-hd';
const SOURCE_SUB = 'rtsp://admin:Sup3rSecreta@10.0.0.1/a';

const ENV_KEYS = [
  'CAMERAS_ENCRYPTION_KEY',
  'CAMERAS_REGISTER_IN_MEDIAMTX',
  'CAMERAS_PREVIEW_SUB_STREAM',
  'WORKERS_READ_FROM_MEDIAMTX',
] as const;

function camera(overrides: Partial<Camera>): Camera {
  return {
    id: CAM_A,
    organizationId: '11111111-1111-4111-8111-111111111111',
    name: 'Cámara',
    location: 'Portón',
    encryptedSourceUrl: encryptString(SOURCE_HD),
    mountPath: 'cam-a',
    registeredInMediamtx: true,
    enableLpr: true,
    enableGuardian: false,
    guardianFaceMode: 'off',
    guardianZones: [],
    guardianPassageLine: null,
    lprSettings: null,
    active: true,
    roles: [],
    ...overrides,
  };
}

/**
 * Resincronización de MediaMTX con `WORKERS_READ_FROM_MEDIAMTX`: además del
 * path principal, el path sub compañero (`<mount>__sub`) de las cámaras con
 * LPR cuya fuente tiene sub-stream derivable.
 */
describe('MediamtxSyncService — path sub compañero', () => {
  const previous: Record<string, string | undefined> = {};
  let rows: Camera[];
  let repo: { find: jest.Mock; update: jest.Mock };
  let mediamtx: {
    getHealth: jest.Mock;
    registerSource: jest.Mock;
    deregisterSource: jest.Mock;
  };
  let logged: string[];
  let service: MediamtxSyncService;

  const UP: MediamtxHealth = {
    ok: true,
    status: 'running',
    details: { version: 'v1.15.2', started: '2026-10-09T12:00:00Z', raw: {} },
  };

  beforeAll(() => {
    for (const key of ENV_KEYS) previous[key] = process.env[key];
  });

  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  beforeEach(() => {
    process.env.CAMERAS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
    // Aísla el compañero del LPR: la vista previa se prueba más abajo.
    process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
    delete process.env.WORKERS_READ_FROM_MEDIAMTX;
    rows = [
      camera({ id: CAM_A, mountPath: 'cam-a' }),
      // Sin LPR (p. ej. solo Guardián): sin compañero.
      camera({ id: CAM_B, mountPath: 'cam-b', enableLpr: false }),
      // Sin mountPath: el mount es el id.
      camera({ id: CAM_C, mountPath: '' }),
    ];
    repo = {
      find: jest.fn(() => Promise.resolve(rows)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    mediamtx = {
      getHealth: jest.fn().mockResolvedValue(UP),
      registerSource: jest.fn().mockResolvedValue(undefined),
      deregisterSource: jest.fn().mockResolvedValue(undefined),
    };
    logged = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });
    }
    service = new MediamtxSyncService(
      repo as unknown as Repository<Camera>,
      mediamtx as unknown as MediamtxService,
    );
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('interruptor apagado: solo los paths principales', async () => {
    const result = await service.resyncAll();

    expect(result).toEqual({ registered: 3, failed: 0, skipped: 0 });
    expect(mediamtx.registerSource).toHaveBeenCalledTimes(3);
    const mounts = mediamtx.registerSource.mock.calls.map(
      (call: unknown[]) => call[0],
    );
    expect(mounts.some((mount) => String(mount).endsWith('__sub'))).toBe(false);
  });

  it('interruptor encendido: registra el compañero de las cámaras con LPR y sub derivable', async () => {
    process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';

    const result = await service.resyncAll();

    expect(result).toEqual({ registered: 3, failed: 0, skipped: 0 });
    expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', SOURCE_HD);
    expect(mediamtx.registerSource).toHaveBeenCalledWith(
      'cam-a__sub',
      SOURCE_SUB,
    );
    expect(mediamtx.registerSource).toHaveBeenCalledWith(
      `${CAM_C}__sub`,
      SOURCE_SUB,
    );
    expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
      'cam-b__sub',
      expect.anything(),
    );
    expect(mediamtx.registerSource).toHaveBeenCalledTimes(5);
  });

  it('una fuente sin sub derivable no genera compañero', async () => {
    process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
    rows = [
      camera({
        id: CAM_A,
        mountPath: 'cam-a',
        encryptedSourceUrl: encryptString(SOURCE_SUB),
      }),
    ];

    await service.resyncAll();

    expect(mediamtx.registerSource).toHaveBeenCalledTimes(1);
    expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', SOURCE_SUB);
  });

  it('si falla el compañero la cámara cuenta como fallida (se reintenta) y el flag del principal no cambia', async () => {
    process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
    rows = [camera({ id: CAM_A, mountPath: 'cam-a' })];
    mediamtx.registerSource.mockImplementation((mount: string) =>
      mount.endsWith('__sub')
        ? Promise.reject(new Error('boom'))
        : Promise.resolve(undefined),
    );

    await expect(service.resyncAll()).resolves.toEqual({
      registered: 0,
      failed: 1,
      skipped: 0,
    });
    expect(repo.update).not.toHaveBeenCalled();
    expect(logged.join('\n')).not.toMatch(/Sup3rSecreta/);
  });

  describe('vista previa en sub-stream (CAMERAS_PREVIEW_SUB_STREAM)', () => {
    beforeEach(() => {
      delete process.env.CAMERAS_PREVIEW_SUB_STREAM; // default: encendida
    });

    it('registra el compañero de toda cámara activa con sub derivable, también SIN LPR', async () => {
      const result = await service.resyncAll();

      expect(result).toEqual({ registered: 3, failed: 0, skipped: 0 });
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        SOURCE_SUB,
      );
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-b__sub',
        SOURCE_SUB,
      );
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        `${CAM_C}__sub`,
        SOURCE_SUB,
      );
    });

    it('la lectura de cámaras pide también active (el criterio es único)', async () => {
      await service.resyncAll();

      const options = repo.find.mock.calls[0][0] as {
        select: Record<string, boolean>;
      };
      expect(options.select.active).toBe(true);
      expect(options.select.enableLpr).toBe(true);
    });

    it('una fuente sin sub derivable no genera compañero y borra uno viejo', async () => {
      rows = [
        camera({
          id: CAM_A,
          mountPath: 'cam-a',
          encryptedSourceUrl: encryptString(SOURCE_SUB),
        }),
      ];

      await service.resyncAll();

      expect(mediamtx.registerSource).toHaveBeenCalledTimes(1);
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
    });

    it('colisión: si <mount>__sub es el mountPath real de otra cámara no se registra ni se borra', async () => {
      rows = [
        camera({ id: CAM_A, mountPath: 'cam-a' }),
        camera({ id: CAM_B, mountPath: 'cam-a__sub' }),
      ];

      await service.resyncAll();

      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', SOURCE_HD);
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        SOURCE_HD,
      ); // el principal REAL de B, no el compañero de A
      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        SOURCE_SUB,
      );
      expect(mediamtx.deregisterSource).not.toHaveBeenCalledWith('cam-a__sub');
    });

    it('un sub que apunta al propio MediaMTX no se registra', async () => {
      rows = [
        camera({
          id: CAM_A,
          mountPath: 'cam-a',
          encryptedSourceUrl: encryptString(
            'rtsp://vigilia-vision:x@mediamtx:8554/cam-hd',
          ),
        }),
      ];

      await service.resyncAll();

      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
    });

    it('vista previa apagada y visión encendida: queda solo el compañero del LPR, y el resto se borra', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';

      await service.resyncAll();

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        SOURCE_SUB,
      );
      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-b__sub',
        expect.anything(),
      );
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-b__sub');
      expect(mediamtx.deregisterSource).not.toHaveBeenCalledWith('cam-a__sub');
    });

    it('vista previa apagada y visión apagada: no toca compañeros', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';

      await service.resyncAll();

      expect(mediamtx.registerSource).toHaveBeenCalledTimes(3);
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
    });

    it('si falla el borrado de un compañero que sobra no cuenta como fallo', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
      mediamtx.deregisterSource.mockRejectedValue(new Error('boom'));

      await expect(service.resyncAll()).resolves.toEqual({
        registered: 3,
        failed: 0,
        skipped: 0,
      });
    });
  });
});
