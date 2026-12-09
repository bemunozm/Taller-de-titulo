import type { Repository } from 'typeorm';
import { CameraStatusService } from './camera-status.service';
import { Camera } from './entities/camera.entity';
import type { MediamtxService } from '../mediamtx/mediamtx.service';
import type { WorkerNotifierService } from '../workers/worker-notifier.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { scopeWhere } from '../common/tenant/tenant-context.util';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CAM_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const TENANT_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };
const SUPER_ADMIN: TenantContext = { organizationId: null, isSuperAdmin: true };
const NO_ORG: TenantContext = { organizationId: null, isSuperAdmin: false };

function camera(overrides: Partial<Camera>): Camera {
  return Object.assign(new Camera(), {
    id: CAM_1,
    mountPath: 'porton',
    active: true,
    registeredInMediamtx: true,
    enableLpr: false,
    enableGuardian: false,
    ...overrides,
  });
}

function managerOk(
  workers: Array<{ cameraId: string; status: string; alive?: boolean }>,
) {
  return {
    ok: true,
    status: 'running',
    details: {
      ok: true,
      running_workers: workers.length,
      workers: workers.map((worker) => ({
        alive: true,
        restarts: 0,
        mode: 'patente',
        ...worker,
      })),
      // Infraestructura que NUNCA debe salir en la respuesta.
      hosts: [{ pid: 4242, rssMb: 812, logPath: 'C:/logs/lpr.log' }],
    },
  };
}

describe('CameraStatusService', () => {
  const previousEnv = { ...process.env };
  let rows: Camera[];
  let find: jest.Mock;
  let listPathReadiness: jest.Mock;
  let mediamtxHealth: jest.Mock;
  let managerHealth: jest.Mock;
  let service: CameraStatusService;

  beforeEach(() => {
    delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;
    delete process.env.CAMERA_STATUS_CACHE_TTL_MS;
    rows = [camera({})];
    find = jest.fn(() => Promise.resolve(rows));
    listPathReadiness = jest.fn().mockResolvedValue(new Map());
    mediamtxHealth = jest.fn().mockResolvedValue({ ok: true });
    managerHealth = jest.fn().mockResolvedValue(managerOk([]));
    service = new CameraStatusService(
      { find } as unknown as Repository<Camera>,
      {
        listPathReadiness,
        getHealth: mediamtxHealth,
      } as unknown as MediamtxService,
      { getHealth: managerHealth } as unknown as WorkerNotifierService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...previousEnv };
  });

  /** Opciones con las que se consultó la BD en la primera lectura. */
  function findOptions(): {
    where: unknown;
    select: Record<string, boolean>;
    order: unknown;
  } {
    const [[options]] = find.mock.calls as Array<
      [
        {
          where: unknown;
          select: Record<string, boolean>;
          order: unknown;
        },
      ]
    >;
    return options;
  }

  describe('alcance', () => {
    it('un actor de condominio solo consulta SU condominio', async () => {
      await service.getStatus(TENANT_A);

      const options = findOptions();
      expect(options.where).toEqual({ organizationId: ORG_A });
    });

    it('super-admin: todas las cámaras', async () => {
      await service.getStatus(SUPER_ADMIN);

      const options = findOptions();
      expect(options.where).toEqual({});
    });

    it('sin condominio (y sin ser super-admin) usa el filtro que no devuelve filas', async () => {
      await service.getStatus(NO_ORG);

      const options = findOptions();
      expect(options.where).toEqual(scopeWhere({}, NO_ORG));
      expect(options.where).not.toEqual({});
    });

    it('no carga la URL de origen cifrada', async () => {
      await service.getStatus(TENANT_A);

      const options = findOptions();
      expect(options.select).not.toHaveProperty('encryptedSourceUrl');
    });
  });

  describe('forma de la respuesta', () => {
    it('cámara con patentes y Guardián: worker propio de cada función (`<id>_guardia` para el Guardián)', async () => {
      rows = [camera({ enableLpr: true, enableGuardian: true })];
      managerHealth.mockResolvedValue(
        managerOk([
          { cameraId: CAM_1, status: 'running' },
          { cameraId: `${CAM_1}_guardia`, status: 'restarting' },
        ]),
      );
      listPathReadiness.mockResolvedValue(new Map([['porton', true]]));

      const result = await service.getStatus(TENANT_A);

      expect(result).toEqual({
        system: {
          video: 'ok',
          plates: 'ok',
          guardian: 'down',
          platesStopped: 0,
          guardianStopped: 1,
        },
        cameras: [
          {
            id: CAM_1,
            state: 'degraded',
            video: { registered: true, ready: true },
            plates: { enabled: true, worker: 'running' },
            guardian: { enabled: true, worker: 'restarting' },
          },
        ],
      });
    });

    it('nunca expone hosts, pids ni rutas del manager', async () => {
      rows = [camera({ enableLpr: true })];
      managerHealth.mockResolvedValue(
        managerOk([{ cameraId: CAM_1, status: 'running' }]),
      );

      const body = JSON.stringify(await service.getStatus(TENANT_A));

      expect(body).not.toMatch(/hosts|4242|logPath|rssMb|lpr\.log/);
    });

    it('ready sale del path de la cámara (mountPath, o el id si no tiene); un path ausente es false', async () => {
      rows = [
        camera({ id: CAM_1, mountPath: 'porton' }),
        camera({ id: CAM_2, mountPath: '' }),
        camera({ id: CAM_3, mountPath: 'otro' }),
      ];
      listPathReadiness.mockResolvedValue(
        new Map([
          ['porton', true],
          [CAM_2, true],
        ]),
      );

      const result = await service.getStatus(TENANT_A);

      expect(result.cameras.map((entry) => entry.video.ready)).toEqual([
        true,
        true,
        false,
      ]);
    });

    it('conserva el orden en que la BD entrega las cámaras (por nombre)', async () => {
      rows = [camera({ id: CAM_2 }), camera({ id: CAM_1 })];

      const result = await service.getStatus(TENANT_A);

      expect(result.cameras.map((entry) => entry.id)).toEqual([CAM_2, CAM_1]);
      expect(findOptions().order).toEqual({
        name: 'ASC',
      });
    });
  });

  describe('estado por cámara', () => {
    it('desactivada: disabled y NO cuenta como worker caído en el sistema', async () => {
      rows = [camera({ active: false, enableLpr: true })];

      const result = await service.getStatus(TENANT_A);

      expect(result.cameras[0].state).toBe('disabled');
      expect(result.system.platesStopped).toBe(0);
      expect(result.system.plates).toBe('disabled');
    });

    it('sin registrar solo cuando CAMERAS_REGISTER_IN_MEDIAMTX está activo', async () => {
      rows = [camera({ registeredInMediamtx: false })];

      expect((await service.getStatus(TENANT_A)).cameras[0].state).toBe('idle');

      service.invalidate();
      process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
      expect((await service.getStatus(TENANT_A)).cameras[0].state).toBe(
        'unregistered',
      );
    });

    it('función encendida sin worker en un manager que responde: degraded (worker "missing")', async () => {
      rows = [camera({ enableLpr: true })];

      const result = await service.getStatus(TENANT_A);

      expect(result.cameras[0]).toMatchObject({
        state: 'degraded',
        plates: { enabled: true, worker: 'missing' },
      });
      expect(result.system).toMatchObject({
        plates: 'down',
        platesStopped: 1,
      });
    });

    it('algunas cámaras con el lector caído: sistema degraded', async () => {
      rows = [
        camera({ id: CAM_1, enableLpr: true }),
        camera({ id: CAM_2, mountPath: 'b', enableLpr: true }),
      ];
      managerHealth.mockResolvedValue(
        managerOk([
          { cameraId: CAM_1, status: 'running' },
          { cameraId: CAM_2, status: 'failed' },
        ]),
      );

      const result = await service.getStatus(TENANT_A);

      expect(result.system).toMatchObject({
        plates: 'degraded',
        platesStopped: 1,
        guardian: 'disabled',
      });
    });
  });

  describe('servicios caídos: nunca falla', () => {
    it('manager caído: worker null, sin marcar degradadas las cámaras; sistema down', async () => {
      rows = [camera({ enableLpr: true, enableGuardian: true })];
      managerHealth.mockResolvedValue({
        ok: false,
        status: 'stopped',
        message: 'ECONNREFUSED 10.0.0.9:8000',
      });

      const result = await service.getStatus(TENANT_A);

      expect(result.cameras[0]).toMatchObject({
        state: 'idle',
        plates: { enabled: true, worker: null },
        guardian: { enabled: true, worker: null },
      });
      expect(result.system).toMatchObject({
        plates: 'down',
        guardian: 'down',
        platesStopped: 0,
        guardianStopped: 0,
      });
      expect(JSON.stringify(result)).not.toContain('ECONNREFUSED');
    });

    it('manager sin configurar: sistema disabled', async () => {
      rows = [camera({ enableLpr: true })];
      managerHealth.mockResolvedValue({ ok: false, status: 'disabled' });

      const result = await service.getStatus(TENANT_A);

      expect(result.system).toMatchObject({
        plates: 'disabled',
        guardian: 'disabled',
      });
      expect(result.cameras[0].state).toBe('idle');
    });

    it('manager "sano" con un details ilegible se trata como caído, no como "todas sin worker"', async () => {
      rows = [camera({ enableLpr: true })];
      managerHealth.mockResolvedValue({
        ok: true,
        status: 'running',
        details: { algo: 'raro' },
      });

      const result = await service.getStatus(TENANT_A);

      expect(result.system.plates).toBe('down');
      expect(result.cameras[0].state).toBe('idle');
    });

    it('MediaMTX sin lista de paths: ready null y video según su health', async () => {
      listPathReadiness.mockResolvedValue(null);

      const ok = await service.getStatus(TENANT_A);
      expect(ok.cameras[0].video.ready).toBeNull();
      expect(ok.system.video).toBe('ok');

      service.invalidate();
      mediamtxHealth.mockResolvedValue({ ok: false });
      const down = await service.getStatus(TENANT_A);
      expect(down.cameras[0].video.ready).toBeNull();
      expect(down.system.video).toBe('down');
    });

    it('con la lista de paths no consulta el health de MediaMTX', async () => {
      await service.getStatus(TENANT_A);

      expect(mediamtxHealth).not.toHaveBeenCalled();
    });

    it('todo lanza excepciones: responde 200 con video down, sistema down y cámaras de la BD', async () => {
      rows = [camera({ enableLpr: true })];
      listPathReadiness.mockRejectedValue(new Error('boom'));
      mediamtxHealth.mockRejectedValue(new Error('boom'));
      managerHealth.mockRejectedValue(new Error('boom'));

      const result = await service.getStatus(TENANT_A);

      expect(result.system).toMatchObject({ video: 'down', plates: 'down' });
      expect(result.cameras).toHaveLength(1);
      expect(result.cameras[0].video.ready).toBeNull();
    });
  });

  describe('caché de lo externo', () => {
    it('varias lecturas seguidas consultan UNA vez a MediaMTX y al manager, incluso entre condominios', async () => {
      await service.getStatus(TENANT_A);
      await service.getStatus(TENANT_A);
      await service.getStatus(SUPER_ADMIN);

      expect(listPathReadiness).toHaveBeenCalledTimes(1);
      expect(managerHealth).toHaveBeenCalledTimes(1);
      // La BD sí se consulta siempre: el estado de la cámara no se cachea.
      expect(find).toHaveBeenCalledTimes(3);
    });

    it('lecturas simultáneas comparten la misma consulta en curso', async () => {
      await Promise.all([
        service.getStatus(TENANT_A),
        service.getStatus(TENANT_A),
        service.getStatus(SUPER_ADMIN),
      ]);

      expect(listPathReadiness).toHaveBeenCalledTimes(1);
    });

    it('vence a los 5 s', async () => {
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(1_000_000);
      await service.getStatus(TENANT_A);

      now.mockReturnValue(1_004_000);
      await service.getStatus(TENANT_A);
      expect(listPathReadiness).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_005_000);
      await service.getStatus(TENANT_A);
      expect(listPathReadiness).toHaveBeenCalledTimes(2);
    });

    it('invalidate fuerza una consulta nueva (tras crear o editar una cámara)', async () => {
      await service.getStatus(TENANT_A);
      service.invalidate();
      await service.getStatus(TENANT_A);

      expect(listPathReadiness).toHaveBeenCalledTimes(2);
    });

    it('CAMERA_STATUS_CACHE_TTL_MS=0 lo desactiva', async () => {
      process.env.CAMERA_STATUS_CACHE_TTL_MS = '0';

      await service.getStatus(TENANT_A);
      await service.getStatus(TENANT_A);

      expect(listPathReadiness).toHaveBeenCalledTimes(2);
    });
  });
  describe('readPlateReaders (señal fiable para el monitor de avisos)', () => {
    function lprCamera(id: string, extra: Partial<Camera> = {}): Camera {
      return camera({
        id,
        name: `Cámara ${id.slice(0, 4)}`,
        enableLpr: true,
        organizationId: ORG_A,
        ...extra,
      });
    }

    it('worker corriendo = up; detenido, fallido o ausente = down', async () => {
      rows = [lprCamera(CAM_1), lprCamera(CAM_2), lprCamera(CAM_3)];
      managerHealth.mockResolvedValue(
        managerOk([
          { cameraId: CAM_1, status: 'running' },
          { cameraId: CAM_2, status: 'failed', alive: false },
        ]),
      );

      const readings = await service.readPlateReaders();

      expect(readings?.map((r) => [r.cameraId, r.state])).toEqual([
        [CAM_1, 'up'],
        [CAM_2, 'down'],
        [CAM_3, 'down'],
      ]);
      expect(readings?.[0]).toMatchObject({ organizationId: ORG_A });
    });

    it('restarting cuenta como caído; starting y pending, como sano', async () => {
      rows = [lprCamera(CAM_1), lprCamera(CAM_2), lprCamera(CAM_3)];
      managerHealth.mockResolvedValue(
        managerOk([
          { cameraId: CAM_1, status: 'restarting' },
          { cameraId: CAM_2, status: 'starting' },
          { cameraId: CAM_3, status: 'pending' },
        ]),
      );

      const readings = await service.readPlateReaders();

      expect(readings?.map((r) => r.state)).toEqual(['down', 'up', 'up']);
    });

    it('sin lectura del manager (caído o sin configurar) devuelve null: no se puede afirmar nada', async () => {
      rows = [lprCamera(CAM_1)];
      managerHealth.mockRejectedValue(new Error('timeout'));
      expect(await service.readPlateReaders()).toBeNull();

      service.invalidate();
      managerHealth.mockResolvedValue({ ok: false, status: 'disabled' });
      expect(await service.readPlateReaders()).toBeNull();
    });

    it('solo cámaras activas con Patentes y con condominio; el video no interviene', async () => {
      rows = [lprCamera(CAM_1), lprCamera(CAM_2, { organizationId: null })];
      managerHealth.mockResolvedValue(
        managerOk([{ cameraId: CAM_1, status: 'running' }]),
      );
      // MediaMTX sin paths "ready" (nadie mira): jamás produce una caída.
      listPathReadiness.mockResolvedValue(new Map([['porton', false]]));

      const readings = await service.readPlateReaders();

      expect(readings?.map((r) => r.cameraId)).toEqual([CAM_1]);
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { active: true, enableLpr: true } }),
      );
    });
  });
});
