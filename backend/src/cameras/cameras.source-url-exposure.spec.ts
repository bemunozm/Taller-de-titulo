import type { Repository } from 'typeorm';
import { CamerasService } from './cameras.service';
import { Camera } from './entities/camera.entity';
import { Role } from '../roles/entities/role.entity';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { MediamtxService } from '../mediamtx/mediamtx.service';
import type { WorkerNotifierService } from '../workers/worker-notifier.service';
import { createMockRepository } from '../test-utils/mock-repository';
import { createTenantContextDouble } from '../test-utils/tenant-context.double';
import { decryptString, encryptString } from '../utils/crypto.util';

const ROLE_ID = 'rrrrrrrr-0000-4000-8000-000000000001';

/** Repositorio de roles que conoce `ROLE_ID` (las cámaras exigen al menos un rol). */
function roleRepository(): Repository<Role> {
  const repository = createMockRepository<Role>();
  repository.findBy.mockImplementation(() =>
    Promise.resolve([Object.assign(new Role(), { id: ROLE_ID })]),
  );
  return repository as unknown as Repository<Role>;
}

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SOURCE = 'rtsp://admin:secreto@10.0.0.1/a';
const NEW_SOURCE = 'rtsp://admin:nueva@10.0.0.7/z';
const COLUMNS: ReadonlyArray<keyof Camera> = [
  'organizationId',
  'name',
  'location',
  'encryptedSourceUrl',
  'mountPath',
  'enableLpr',
  'enableGuardian',
  'active',
];

/** Cámara como la entrega TypeORM: una instancia real de la entidad. */
function cameraInstance(overrides: Partial<Camera> = {}): Camera {
  return Object.assign(new Camera(), {
    id: CAM_A,
    organizationId: ORG_A,
    name: 'Cámara',
    location: 'Portón',
    encryptedSourceUrl: encryptString(SOURCE),
    mountPath: 'cam-a',
    registeredInMediamtx: true,
    enableLpr: false,
    enableGuardian: false,
    guardianZones: [],
    guardianPassageLine: null,
    guardianFaceMode: 'off',
    lprSettings: null,
    active: true,
    roles: [],
    ...overrides,
  });
}

/** Lo que Express serializa al responder: `JSON.stringify` del valor devuelto. */
function wire(value: unknown): string {
  return JSON.stringify(value);
}

describe('Camera: encryptedSourceUrl nunca sale hacia el cliente', () => {
  const previousKey = process.env.CAMERAS_ENCRYPTION_KEY;
  let stored: Camera;
  let repo: {
    find: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
  };
  let mediamtx: { registerSource: jest.Mock; deregisterSource: jest.Mock };
  let service: CamerasService;

  beforeAll(() => {
    process.env.CAMERAS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  });

  afterAll(() => {
    if (previousKey === undefined) {
      delete process.env.CAMERAS_ENCRYPTION_KEY;
    } else {
      process.env.CAMERAS_ENCRYPTION_KEY = previousKey;
    }
  });

  beforeEach(() => {
    stored = cameraInstance();
    repo = {
      find: jest.fn(() => Promise.resolve([stored])),
      findOne: jest.fn((options: { where: { mountPath?: string } }) =>
        // La búsqueda de mountPath libre (generateUniqueMountPath) no encuentra nada.
        Promise.resolve(options.where.mountPath ? null : stored),
      ),
      save: jest.fn((entity: Camera) => Promise.resolve(entity)),
      // Igual que TypeORM: `create` copia solo las columnas conocidas.
      create: jest.fn((data: Record<string, unknown>) => {
        const created = new Camera();
        for (const column of COLUMNS) {
          if (column in data) {
            Object.assign(created, { [column]: data[column] });
          }
        }
        return created;
      }),
    };
    mediamtx = {
      registerSource: jest.fn().mockResolvedValue(undefined),
      deregisterSource: jest.fn().mockResolvedValue(undefined),
    };
    service = new CamerasService(
      repo as unknown as Repository<Camera>,
      roleRepository(),
      createTenantContextDouble(
        { organizationId: ORG_A, isSuperAdmin: false },
        [ORG_A],
      ) as unknown as TenantContextService,
      mediamtx as unknown as MediamtxService,
      undefined,
      {
        registerCamera: jest.fn().mockResolvedValue(undefined),
        unregisterCamera: jest.fn().mockResolvedValue(undefined),
      } as unknown as WorkerNotifierService,
    );
  });

  describe('serialización de la entidad', () => {
    it('JSON.stringify omite encryptedSourceUrl pero conserva el resto', () => {
      const json = JSON.parse(wire(cameraInstance())) as Record<
        string,
        unknown
      >;

      expect(json).not.toHaveProperty('encryptedSourceUrl');
      expect(json).toMatchObject({
        id: CAM_A,
        name: 'Cámara',
        mountPath: 'cam-a',
        organizationId: ORG_A,
      });
    });

    it('la propiedad sigue legible en memoria (uso interno)', () => {
      const camera = cameraInstance();

      expect(camera.encryptedSourceUrl).toEqual(expect.any(String));
      expect(decryptString(camera.encryptedSourceUrl)).toBe(SOURCE);
      // toJSON no es enumerable: no aparece al clonar ni al iterar.
      expect(Object.keys(camera)).not.toContain('toJSON');
      expect(Object.keys({ ...camera })).toContain('encryptedSourceUrl');
    });

    it('también al anidarse (Role.cameras, listas)', () => {
      const role = Object.assign(new Role(), {
        id: 'r1',
        name: 'Residente',
        cameras: [cameraInstance()],
      });

      expect(wire({ data: [role] })).not.toContain('encryptedSourceUrl');
      expect(wire({ data: [role] })).toContain('cam-a');
    });
  });

  describe('respuestas HTTP del servicio', () => {
    it('findAll (GET /cameras)', async () => {
      const body = wire(await service.findAll());

      expect(body).not.toContain('encryptedSourceUrl');
      expect(body).not.toContain(stored.encryptedSourceUrl);
      expect(body).toContain('cam-a');
    });

    it('findOne (GET /cameras/:id)', async () => {
      const body = wire(await service.findOne(CAM_A));

      expect(body).not.toContain('encryptedSourceUrl');
      expect(body).not.toContain(stored.encryptedSourceUrl);
      expect(body).toContain(CAM_A);
    });

    it('create (POST /cameras): ni cifrada ni la URL en claro', async () => {
      const body = wire(
        await service.create({
          name: 'Nueva',
          sourceUrl: SOURCE,
          roleIds: [ROLE_ID],
        }),
      );

      expect(body).not.toContain('encryptedSourceUrl');
      expect(body).not.toContain('secreto');
      expect(body).not.toContain('sourceUrl');
      expect(body).toContain('nueva');
    });

    it('update (PATCH /cameras/:id): no devuelve la URL cifrada ni la nueva en claro', async () => {
      const response = await service.update(CAM_A, { sourceUrl: NEW_SOURCE });
      const body = wire(response);

      expect(body).not.toContain('encryptedSourceUrl');
      expect(body).not.toContain('sourceUrl');
      expect(body).not.toContain('nueva');
      // La entidad guardada sí lleva la URL nueva cifrada.
      const saved = (repo.save.mock.calls as Array<[Camera]>)[0][0];
      expect(decryptString(saved.encryptedSourceUrl)).toBe(NEW_SOURCE);
    });
  });

  describe('flujos internos siguen obteniendo la URL', () => {
    it('GET /cameras/:id/source devuelve la URL descifrada', async () => {
      await expect(service.getDecryptedSourceUrl(CAM_A)).resolves.toBe(SOURCE);
    });

    it('GET /cameras/:id/has-source', async () => {
      await expect(service.hasSource(CAM_A)).resolves.toBe(true);

      stored = cameraInstance({
        encryptedSourceUrl: null as unknown as string,
      });
      await expect(service.hasSource(CAM_A)).resolves.toBe(false);
    });

    it('registro en MediaMTX usa la URL descifrada', async () => {
      process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
      try {
        await expect(service.registerInMediamtx(CAM_A)).resolves.toBe(true);
      } finally {
        delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;
      }

      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', SOURCE);
    });

    it('re-registro (WHEP) usa la URL descifrada', async () => {
      await expect(service.reregisterInMediamtx(CAM_A)).resolves.toBe(true);

      expect(mediamtx.registerSource).toHaveBeenCalledWith('cam-a', SOURCE);
    });

    it('update sin sourceUrl conserva la URL cifrada (el save no la pierde)', async () => {
      await service.update(CAM_A, { name: 'Otro nombre' });

      const saved = (repo.save.mock.calls as Array<[Camera]>)[0][0];
      expect(decryptString(saved.encryptedSourceUrl)).toBe(SOURCE);
    });
  });
});
