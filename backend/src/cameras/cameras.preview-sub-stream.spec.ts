import { FindOperator, type Repository } from 'typeorm';
import { CamerasService, type CameraWithOrganization } from './cameras.service';
import type { CameraActor, CameraSummary } from './camera-visibility';
import { Camera } from './entities/camera.entity';
import { Role } from '../roles/entities/role.entity';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { MediamtxService } from '../mediamtx/mediamtx.service';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { encryptString } from '../utils/crypto.util';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ROLE_ID = 'rrrrrrrr-0000-4000-8000-000000000001';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };

const ORIGIN_HD = 'rtsp://admin:secreto@10.0.0.1/a-hd';
const ORIGIN_SUB = 'rtsp://admin:secreto@10.0.0.1/a';
const ORIGIN_PLAIN = 'rtsp://admin:secreto@10.0.0.1/b';

type Where = Record<string, unknown>;

function matchesWhere(row: Camera, where: Where): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      return expected.type === 'isNull' ? actual === null : false;
    }
    return actual === expected;
  });
}

const ENV_KEYS = [
  'CAMERAS_ENCRYPTION_KEY',
  'CAMERAS_REGISTER_IN_MEDIAMTX',
  'CAMERAS_PREVIEW_SUB_STREAM',
  'CAMERAS_STRICT_REGISTRATION',
  'WORKERS_READ_FROM_MEDIAMTX',
  'MEDIAMTX_VISION_SECRET',
  'MEDIAMTX_RTSP_URL',
] as const;

const ADMIN: CameraActor = {
  roles: [{ id: ROLE_ID, permissions: [{ name: 'cameras.update' }] }],
};
const RESIDENT: CameraActor = {
  roles: [{ id: ROLE_ID, permissions: [{ name: 'streams.read' }] }],
};

/**
 * Vista previa en sub-stream (`CAMERAS_PREVIEW_SUB_STREAM`): el path compañero
 * `<mount>__sub` ya no depende del LPR, y cada cámara informa `hasSubStream`.
 */
describe('CamerasService — vista previa en sub-stream', () => {
  const previousEnv: Record<string, string | undefined> = {};
  let rows: Camera[];
  let repo: {
    findOne: jest.Mock;
    find: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  let tenantContext: TenantContextDouble;
  let mediamtx: { registerSource: jest.Mock; deregisterSource: jest.Mock };
  let workerNotifier: {
    registerCamera: jest.Mock;
    unregisterCamera: jest.Mock;
  };
  let service: CamerasService;

  beforeAll(() => {
    for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
  });

  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });

  function camera(overrides: Partial<Camera>): Camera {
    return Object.assign(new Camera(), {
      id: CAM_A,
      organizationId: ORG_A,
      name: 'Cámara',
      location: 'Portón',
      encryptedSourceUrl: encryptString(ORIGIN_HD),
      mountPath: 'cam-a',
      registeredInMediamtx: true,
      enableLpr: false,
      enableGuardian: false,
      guardianFaceMode: 'off',
      guardianZones: [],
      guardianPassageLine: null,
      lprSettings: null,
      active: true,
      roles: [Object.assign(new Role(), { id: ROLE_ID })],
      ...overrides,
    });
  }

  function build(): CamerasService {
    return new CamerasService(
      repo as unknown as Repository<Camera>,
      {
        findBy: jest.fn((options: { id: FindOperator<string[]> }) =>
          Promise.resolve(
            options.id.value.map((id) => Object.assign(new Role(), { id })),
          ),
        ),
      } as unknown as Repository<Role>,
      tenantContext as unknown as TenantContextService,
      mediamtx as unknown as MediamtxService,
      undefined,
      workerNotifier as unknown as WorkerNotifierService,
    );
  }

  beforeEach(() => {
    process.env.CAMERAS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
    delete process.env.CAMERAS_PREVIEW_SUB_STREAM; // default: encendida
    delete process.env.CAMERAS_STRICT_REGISTRATION;
    delete process.env.WORKERS_READ_FROM_MEDIAMTX;
    delete process.env.MEDIAMTX_VISION_SECRET;
    delete process.env.MEDIAMTX_RTSP_URL;

    rows = [camera({})];
    repo = {
      findOne: jest.fn((options: { where: Where | Where[] }) => {
        const conditions = Array.isArray(options.where)
          ? options.where
          : [options.where];
        return Promise.resolve(
          rows.find((row) => conditions.some((w) => matchesWhere(row, w))) ??
            null,
        );
      }),
      find: jest.fn(() => Promise.resolve(rows)),
      save: jest.fn((entity: Camera) => Promise.resolve(entity)),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    tenantContext = createTenantContextDouble(CTX_A, [ORG_A, ORG_B]);
    mediamtx = {
      registerSource: jest.fn().mockResolvedValue(undefined),
      deregisterSource: jest.fn().mockResolvedValue(undefined),
    };
    workerNotifier = {
      registerCamera: jest.fn().mockResolvedValue(undefined),
      unregisterCamera: jest.fn().mockResolvedValue(undefined),
    };
    service = build();
  });

  describe('registro del path compañero', () => {
    it('se registra para una cámara ACTIVA sin LPR cuando la vista previa está encendida', async () => {
      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', ORIGIN_HD);
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        ORIGIN_SUB,
      );
    });

    it('vista previa apagada, sin LPR: no se registra y se borra uno viejo', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
      process.env.MEDIAMTX_VISION_SECRET =
        'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe-_Uo';
      process.env.MEDIAMTX_RTSP_URL = 'rtsp://mediamtx:8554';

      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
    });

    it('vista previa apagada con LPR y visión central: el LPR conserva su compañero', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
      process.env.MEDIAMTX_VISION_SECRET =
        'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe-_Uo';
      process.env.MEDIAMTX_RTSP_URL = 'rtsp://mediamtx:8554';
      rows[0].enableLpr = true;

      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        ORIGIN_SUB,
      );
    });

    it('vista previa y visión apagadas: no se maneja ningún compañero', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';

      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).toHaveBeenCalledTimes(1);
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
    });

    it('sin CAMERAS_REGISTER_IN_MEDIAMTX la función queda inerte (nadie registra nada)', async () => {
      delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;

      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
    });
  });

  describe('borrado del path compañero', () => {
    it('desactivar la cámara borra el principal y el compañero', async () => {
      await service.update(CAM_A, { active: false });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
    });

    it('eliminar la cámara borra el principal y el compañero', async () => {
      await service.remove(CAM_A);

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
    });

    it('cambiar el origen a uno sin sub derivable borra el compañero', async () => {
      await service.update(CAM_A, { sourceUrl: ORIGIN_PLAIN });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
    });

    it('renombrar la cámara borra el compañero del mount viejo y registra el nuevo', async () => {
      await service.update(CAM_A, { name: 'Portón Nuevo' });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'porton-nuevo__sub',
        ORIGIN_SUB,
      );
    });
  });

  describe('reregisterInMediamtx (recuperación de WHEP)', () => {
    it('re-registra también el compañero', async () => {
      await expect(service.reregisterInMediamtx(CAM_A)).resolves.toBe(true);

      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', ORIGIN_HD);
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        ORIGIN_SUB,
      );
    });
  });

  describe('hasSubStream', () => {
    function setup(): void {
      rows = [
        camera({ id: CAM_A, mountPath: 'cam-a' }),
        camera({
          id: CAM_B,
          mountPath: 'cam-b',
          encryptedSourceUrl: encryptString(ORIGIN_PLAIN),
        }),
        camera({ id: CAM_C, mountPath: 'cam-c', active: false }),
      ];
    }

    const flags = (list: Array<{ id: string; hasSubStream?: boolean }>) =>
      Object.fromEntries(list.map((c) => [c.id, c.hasSubStream]));

    it('vista completa: true solo si está activa y el origen tiene sub derivable', async () => {
      setup();

      const list = (await service.findAllForActor(
        ADMIN,
      )) as CameraWithOrganization[];

      expect(flags(list)).toEqual({
        [CAM_A]: true,
        [CAM_B]: false,
        [CAM_C]: false,
      });
    });

    it('vista reducida (toCameraSummary): mismo criterio', async () => {
      setup();

      const list = (await service.findAllForActor(RESIDENT)) as CameraSummary[];

      expect(flags(list)).toEqual({
        [CAM_A]: true,
        [CAM_B]: false,
        [CAM_C]: false,
      });
    });

    it('GET /:id en ambas vistas', async () => {
      setup();

      await expect(service.findOneForActor(CAM_A, ADMIN)).resolves.toEqual(
        expect.objectContaining({ hasSubStream: true }),
      );
      await expect(service.findOneForActor(CAM_A, RESIDENT)).resolves.toEqual(
        expect.objectContaining({ hasSubStream: true }),
      );
      await expect(service.findOneForActor(CAM_B, RESIDENT)).resolves.toEqual(
        expect.objectContaining({ hasSubStream: false }),
      );
    });

    it('con la vista previa apagada es false aunque el LPR mantenga su compañero', async () => {
      setup();
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
      rows[0].enableLpr = true;

      const list = (await service.findAllForActor(
        ADMIN,
      )) as CameraWithOrganization[];

      expect(list.every((c) => c.hasSubStream === false)).toBe(true);
    });

    it('sin CAMERAS_REGISTER_IN_MEDIAMTX es false y siempre se sirve main', async () => {
      setup();
      delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;

      const list = (await service.findAllForActor(
        ADMIN,
      )) as CameraWithOrganization[];

      expect(list.every((c) => c.hasSubStream === false)).toBe(true);
      await expect(service.getWhepPaths(CAM_A)).resolves.toEqual({
        cameraId: CAM_A,
        mountPath: 'cam-a',
        subMountPath: null,
      });
    });

    it('un origen que no se puede descifrar da false sin romper el listado', async () => {
      setup();
      rows[0].encryptedSourceUrl = 'no-es-un-cifrado-valido';

      const list = (await service.findAllForActor(
        ADMIN,
      )) as CameraWithOrganization[];

      expect(flags(list)[CAM_A]).toBe(false);
    });

    it('nunca expone la URL de origen (ni cifrada ni descifrada)', async () => {
      setup();

      const full = JSON.stringify(await service.findAllForActor(ADMIN));
      const summary = JSON.stringify(await service.findAllForActor(RESIDENT));

      for (const wire of [full, summary]) {
        expect(wire).toContain('"hasSubStream"');
        expect(wire).not.toContain('10.0.0.1');
        expect(wire).not.toContain('secreto');
        expect(wire).not.toContain('encryptedSourceUrl');
      }
    });
  });

  describe('colisión: un mountPath real terminado en __sub', () => {
    // Fila antigua: la cámara B tiene mountPath 'cam-a__sub', justo el compañero de A.
    const withCollision = (): void => {
      rows = [
        camera({ id: CAM_A, mountPath: 'cam-a' }),
        camera({ id: CAM_B, mountPath: 'cam-a__sub' }),
      ];
    };

    it('el compañero de A no se registra ni se borra encima del principal de B', async () => {
      withCollision();

      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', ORIGIN_HD);
      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
      expect(mediamtx.deregisterSource).not.toHaveBeenCalledWith('cam-a__sub');
    });

    it('desactivar o eliminar A no borra el path principal de B', async () => {
      withCollision();

      await service.update(CAM_A, { active: false });
      await service.remove(CAM_A);

      expect(mediamtx.deregisterSource).not.toHaveBeenCalledWith('cam-a__sub');
    });

    it('hasSubStream=false para A y getWhepPaths sin compañero; B conserva el suyo', async () => {
      withCollision();

      const list = (await service.findAllForActor(
        ADMIN,
      )) as CameraWithOrganization[];
      const byId = Object.fromEntries(list.map((c) => [c.id, c.hasSubStream]));
      expect(byId[CAM_A]).toBe(false);
      expect(byId[CAM_B]).toBe(true);
      await expect(service.findOneForActor(CAM_A, RESIDENT)).resolves.toEqual(
        expect.objectContaining({ hasSubStream: false }),
      );
      await expect(service.getWhepPaths(CAM_A)).resolves.toEqual({
        cameraId: CAM_A,
        mountPath: 'cam-a',
        subMountPath: null,
      });
      await expect(service.getWhepPaths(CAM_B)).resolves.toEqual({
        cameraId: CAM_B,
        mountPath: 'cam-a__sub',
        subMountPath: 'cam-a__sub__sub',
      });
    });
  });

  describe('generateUniqueMountPath', () => {
    it('nunca devuelve un mount terminado en __sub', async () => {
      rows = [];
      const generate = (
        service as unknown as {
          generateUniqueMountPath: (base: string) => Promise<string>;
        }
      ).generateUniqueMountPath.bind(service);

      const mount = await generate('cam__sub');

      expect(mount.endsWith('__sub')).toBe(false);
      expect(mount).toBe('cam__sub-1');
    });

    it('un mount normal se devuelve tal cual', async () => {
      rows = [];
      const generate = (
        service as unknown as {
          generateUniqueMountPath: (base: string) => Promise<string>;
        }
      ).generateUniqueMountPath.bind(service);

      await expect(generate('porton')).resolves.toBe('porton');
    });
  });

  describe('getWhepPaths', () => {
    it('devuelve el mount y su compañero cuando la vista previa puede usarlo', async () => {
      await expect(service.getWhepPaths(CAM_A)).resolves.toEqual({
        cameraId: CAM_A,
        mountPath: 'cam-a',
        subMountPath: 'cam-a__sub',
      });
    });

    it('sin mountPath usa el id como mount', async () => {
      rows = [camera({ id: CAM_A, mountPath: '' })];

      await expect(service.getWhepPaths(CAM_A)).resolves.toEqual({
        cameraId: CAM_A,
        mountPath: CAM_A,
        subMountPath: `${CAM_A}__sub`,
      });
    });

    it.each([
      ['origen sin sub derivable', { encryptedSourceUrl: ORIGIN_PLAIN }],
      ['cámara inactiva', { active: false }],
    ])('sin compañero: %s', async (_label, patch) => {
      rows = [
        camera({
          ...patch,
          ...('encryptedSourceUrl' in patch
            ? { encryptedSourceUrl: encryptString(patch.encryptedSourceUrl) }
            : {}),
        }),
      ];

      await expect(service.getWhepPaths(CAM_A)).resolves.toEqual({
        cameraId: CAM_A,
        mountPath: 'cam-a',
        subMountPath: null,
      });
    });
  });
});
