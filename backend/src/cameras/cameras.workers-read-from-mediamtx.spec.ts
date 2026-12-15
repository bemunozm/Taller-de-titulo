import { BadRequestException } from '@nestjs/common';
import { FindOperator, type Repository } from 'typeorm';
import { CamerasService } from './cameras.service';
import { Camera } from './entities/camera.entity';
import { Role } from '../roles/entities/role.entity';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { MediamtxService } from '../mediamtx/mediamtx.service';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { encryptString } from '../utils/crypto.util';
import { visionPathPassword } from '../mediamtx/mediamtx-credentials';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEW_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ROLE_1 = 'rrrrrrrr-0000-4000-8000-000000000001';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };

const VISION_SECRET = 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe-_Uo';
const ORIGIN_HD = 'rtsp://admin:secreto@10.0.0.1/a-hd';
const ORIGIN_PLAIN = 'rtsp://admin:secreto@10.0.0.1/a';
/** URL central de un path: la contraseña es HMAC(secreto, "id:path"), nunca el secreto. */
const CENTRAL = (path: string, cameraId: string = CAM_A): string =>
  `rtsp://vigilia-vision:${visionPathPassword(VISION_SECRET, cameraId, path)}@mediamtx:8554/${path}`;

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

/**
 * WORKERS_READ_FROM_MEDIAMTX: los workers de visión reciben la URL del MediaMTX
 * central (y el sub-stream compañero del LPR), nunca la de origen; el backend
 * mantiene el path `<mount>__sub` en MediaMTX.
 */
describe('CamerasService — workers leen del MediaMTX central', () => {
  const previousEnv: Record<string, string | undefined> = {};
  let rows: Camera[];
  let repo: {
    findOne: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    create: jest.Mock;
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
    return {
      id: CAM_A,
      organizationId: ORG_A,
      name: 'Cámara',
      location: 'Portón',
      encryptedSourceUrl: encryptString(ORIGIN_HD),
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

  function switchOn(): void {
    process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
    process.env.MEDIAMTX_VISION_SECRET = VISION_SECRET;
    process.env.MEDIAMTX_RTSP_URL = 'rtsp://mediamtx:8554';
  }

  /** Ningún argumento de ninguna llamada a los workers puede ser la URL de origen. */
  function expectNoOriginLeak(): void {
    const calls: unknown[][] = [
      ...(workerNotifier.registerCamera.mock.calls as unknown[][]),
      ...(workerNotifier.unregisterCamera.mock.calls as unknown[][]),
    ];
    for (const args of calls) {
      expect(JSON.stringify(args)).not.toContain('10.0.0.1');
      expect(JSON.stringify(args)).not.toContain('secreto');
    }
  }

  beforeEach(() => {
    process.env.CAMERAS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
    // Aísla el compañero del LPR: la vista previa tiene su propio spec.
    process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
    delete process.env.CAMERAS_STRICT_REGISTRATION;
    delete process.env.WORKERS_READ_FROM_MEDIAMTX;
    delete process.env.MEDIAMTX_VISION_SECRET;
    delete process.env.MEDIAMTX_RTSP_URL;

    rows = [camera({})];
    repo = {
      findOne: jest.fn((options: { where: Where }) =>
        Promise.resolve(
          rows.find((row) => matchesWhere(row, options.where)) ?? null,
        ),
      ),
      save: jest.fn((entity: Camera) => Promise.resolve(entity)),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn(
        (data: Partial<Camera>) => ({ id: NEW_ID, ...data }) as Camera,
      ),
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
    const roleFindBy = jest.fn((options: { id: FindOperator<string[]> }) =>
      Promise.resolve(
        options.id.value.map((id) => Object.assign(new Role(), { id })),
      ),
    );
    service = new CamerasService(
      repo as unknown as Repository<Camera>,
      { findBy: roleFindBy } as unknown as Repository<Role>,
      tenantContext as unknown as TenantContextService,
      mediamtx as unknown as MediamtxService,
      undefined,
      workerNotifier as unknown as WorkerNotifierService,
    );
  });

  describe('interruptor apagado (comportamiento histórico)', () => {
    it('el LPR recibe la URL de origen, sin sub-stream ni path compañero', async () => {
      await service.updateLprStatus(CAM_A, true);

      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        ORIGIN_HD,
        'cam-a',
      );
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
    });

    it('un PATCH no registra ni borra paths compañeros', async () => {
      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
      expect(mediamtx.deregisterSource).not.toHaveBeenCalledWith('cam-a__sub');
    });

    it('/source devuelve la URL de origen sin subSourceUrl', async () => {
      await expect(
        service.getWorkerStreamsForOrganization(CAM_A, ORG_A),
      ).resolves.toEqual({ sourceUrl: ORIGIN_HD });
    });
  });

  describe('interruptor encendido', () => {
    beforeEach(switchOn);

    it('enable-lpr: registra el sub en MediaMTX ANTES de avisar al LPR, con las URLs centrales', async () => {
      await service.updateLprStatus(CAM_A, true);

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        CENTRAL('cam-a'),
        'cam-a',
        undefined,
        CENTRAL('cam-a__sub'),
      );
      expect(mediamtx.registerSource.mock.invocationCallOrder[0]).toBeLessThan(
        workerNotifier.registerCamera.mock.invocationCallOrder[0],
      );
      expectNoOriginLeak();
    });

    it('enable-lpr sin sub derivable (la URL no termina en -hd): sin sub y sin compañero', async () => {
      rows[0].encryptedSourceUrl = encryptString(ORIGIN_PLAIN);

      await service.updateLprStatus(CAM_A, true);

      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        CENTRAL('cam-a'),
        'cam-a',
      );
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expectNoOriginLeak();
    });

    it('disable-lpr: borra el path compañero y da de baja el worker', async () => {
      rows[0].enableLpr = true;

      await service.updateLprStatus(CAM_A, false);

      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(CAM_A);
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
    });

    it('Guardián: URL central del principal y NUNCA sub-stream', async () => {
      rows[0].enableLpr = false;

      await service.updateGuardianStatus(CAM_A, true);

      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
        CENTRAL('cam-a'),
        'cam-a',
        'guardia',
      );
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expectNoOriginLeak();
    });

    it('PATCH con LPR y Guardián: ambos workers con URL central, solo el LPR con sub; MediaMTX antes que los workers', async () => {
      rows[0].enableLpr = true;
      rows[0].enableGuardian = true;

      await service.update(CAM_A, {
        sourceUrl: ORIGIN_HD.replace('/a-', '/b-'),
      });

      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        CENTRAL('cam-a'),
        'cam-a',
        undefined,
        CENTRAL('cam-a__sub'),
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
        CENTRAL('cam-a'),
        'cam-a',
        'guardia',
      );
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        'rtsp://admin:secreto@10.0.0.1/b',
      );
      expect(
        Math.max(...mediamtx.registerSource.mock.invocationCallOrder),
      ).toBeLessThan(
        Math.min(...workerNotifier.registerCamera.mock.invocationCallOrder),
      );
      expectNoOriginLeak();
    });

    it('PATCH que cambia la fuente a una sin sub: borra el compañero y el LPR queda sin subRtspUrl', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { sourceUrl: ORIGIN_PLAIN });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        CENTRAL('cam-a'),
        'cam-a',
      );
    });

    it('PATCH que renombra: el compañero del mount viejo se borra y el nuevo se registra', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { name: 'Portón Nuevo' });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'porton-nuevo__sub',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        CENTRAL('porton-nuevo'),
        'porton-nuevo',
        undefined,
        CENTRAL('porton-nuevo__sub'),
      );
    });

    it('PATCH que apaga LPR con la cámara activa: borra el compañero', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { enableLpr: false });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
        'cam-a__sub',
        expect.anything(),
      );
    });

    it('desactivar la cámara: se borran el path principal y el compañero', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { active: false });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    });

    it('eliminar la cámara: se borran el path principal y el compañero', async () => {
      await service.remove(CAM_A);

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a__sub');
    });

    it('registerInMediamtx (reintento manual): compañero antes del LPR, URL central', async () => {
      const result = await service.registerInMediamtxWithReason(CAM_A);

      expect(result).toEqual({ registered: true });
      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', ORIGIN_HD);
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a__sub',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        CENTRAL('cam-a'),
        'cam-a',
        undefined,
        CENTRAL('cam-a__sub'),
      );
      expectNoOriginLeak();
    });

    it('creación: registra principal y compañero, y el LPR recibe URLs centrales', async () => {
      await service.create({
        name: 'Estacionamiento',
        sourceUrl: ORIGIN_HD,
        roleIds: [ROLE_1],
        enableLpr: true,
        active: true,
      });

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'estacionamiento',
        ORIGIN_HD,
      );
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'estacionamiento__sub',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        NEW_ID,
        CENTRAL('estacionamiento', NEW_ID),
        'estacionamiento',
        undefined,
        CENTRAL('estacionamiento__sub', NEW_ID),
      );
      expectNoOriginLeak();
    });

    it('un fallo registrando el compañero no rompe el guardado (best-effort)', async () => {
      mediamtx.registerSource.mockImplementation((mount: string) =>
        mount.endsWith('__sub')
          ? Promise.reject(new Error('boom'))
          : Promise.resolve(undefined),
      );

      await expect(service.updateLprStatus(CAM_A, true)).resolves.toEqual(
        expect.objectContaining({ enableLpr: true }),
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalled();
    });

    it('si falta el secreto NO cae a la URL de origen: no se notifica ningún worker', async () => {
      delete process.env.MEDIAMTX_VISION_SECRET;

      await service.updateLprStatus(CAM_A, true);

      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    });

    it('/source: URL central y subSourceUrl para una cámara con LPR', async () => {
      await expect(
        service.getWorkerStreamsForOrganization(CAM_A, ORG_A),
      ).resolves.toEqual({
        sourceUrl: CENTRAL('cam-a'),
        subSourceUrl: CENTRAL('cam-a__sub'),
      });
    });

    describe('cadena del ataque entre condominios', () => {
      const ATTACK =
        'rtsp://vigilia-vision:lo-que-sea@mediamtx:8554/cam-de-otro';

      it('/source solo entrega la contraseña derivada de SU path, nunca el secreto maestro', async () => {
        const result = await service.getWorkerStreamsForOrganization(
          CAM_A,
          ORG_A,
        );

        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain(VISION_SECRET);
        const password = new URL(result.sourceUrl as string).password;
        expect(password).toBe(
          visionPathPassword(VISION_SECRET, CAM_A, 'cam-a'),
        );
        // la URL del administrador (path cam-a) no vale para el path de otra cámara
        expect(password).not.toBe(
          visionPathPassword(VISION_SECRET, CAM_A, 'cam-de-otro'),
        );
        expect(password).not.toBe(
          visionPathPassword(VISION_SECRET, CAM_A, 'cam-a__sub'),
        );
      });

      it('editar una cámara para que su origen apunte al MediaMTX con credenciales de visión -> 400 y no se guarda', async () => {
        await expect(
          service.update(CAM_A, { sourceUrl: ATTACK }),
        ).rejects.toThrow(BadRequestException);

        expect(repo.save).not.toHaveBeenCalled();
        expect(mediamtx.registerSource).not.toHaveBeenCalled();
        expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      });

      it('el mensaje de error no cita la URL ni el secreto', async () => {
        const error = await service
          .update(CAM_A, { sourceUrl: ATTACK })
          .then(() => null)
          .catch((e: unknown) => e);

        expect(
          JSON.stringify((error as BadRequestException).getResponse()),
        ).not.toContain('lo-que-sea');
      });

      it.each([
        'rtsp://relay-reader:x@mediamtx:8554/cam-de-otro',
        'rtsp://localhost:8554/cam-de-otro',
        'rtsp://127.0.0.1:8554/cam-de-otro',
      ])(
        'apuntar el origen al host:puerto del MediaMTX (%s) -> 400',
        async (url) => {
          await expect(
            service.update(CAM_A, { sourceUrl: url }),
          ).rejects.toThrow(BadRequestException);
          expect(repo.save).not.toHaveBeenCalled();
        },
      );

      it('crear una cámara con ese origen -> 400 y no se guarda', async () => {
        await expect(
          service.create({
            name: 'Atacante',
            sourceUrl: ATTACK,
            roleIds: [ROLE_1],
          }),
        ).rejects.toThrow(BadRequestException);
        expect(repo.save).not.toHaveBeenCalled();
      });

      it('un origen legítimo en red privada sigue guardándose', async () => {
        await service.update(CAM_A, {
          sourceUrl: 'rtsp://relay-reader:x@100.83.23.95:8554/porton-hd',
        });

        expect(repo.save).toHaveBeenCalled();
      });

      it('un origen ya guardado que apunte al MediaMTX no genera path sub', async () => {
        rows[0].enableLpr = true;
        rows[0].encryptedSourceUrl = encryptString(
          'rtsp://mediamtx:8554/algo-hd',
        );

        await service.updateLprStatus(CAM_A, true);

        expect(mediamtx.registerSource).not.toHaveBeenCalledWith(
          'cam-a__sub',
          expect.anything(),
        );
      });
    });

    it('/source: sin LPR (solo Guardián) no hay subSourceUrl', async () => {
      rows[0].enableLpr = false;
      rows[0].enableGuardian = true;

      await expect(
        service.getWorkerStreamsForOrganization(CAM_A, ORG_A),
      ).resolves.toEqual({ sourceUrl: CENTRAL('cam-a') });
    });

    it('/source: cámara de otro condominio -> 404 y sin sourceUrl de origen', async () => {
      await expect(
        service.getWorkerStreamsForOrganization(CAM_A, ORG_B),
      ).rejects.toThrow('no encontrada');
    });

    it('/source: cámara sin fuente -> sourceUrl null', async () => {
      rows[0].encryptedSourceUrl = '';

      await expect(
        service.getWorkerStreamsForOrganization(CAM_A, ORG_A),
      ).resolves.toEqual({ sourceUrl: null });
    });
  });
});
