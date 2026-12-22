import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DataSource, FindOperator, type Repository } from 'typeorm';
import { CamerasService } from './cameras.service';
import { Camera } from './entities/camera.entity';
import { UpdateLprSettingsDto } from './dto/lpr-settings.dto';
import { Role } from '../roles/entities/role.entity';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { MediamtxService } from '../mediamtx/mediamtx.service';
import {
  CAMERA_ANALYSIS_FORBIDDEN_MESSAGE,
  CAMERA_INACTIVE_REGISTER_REASON,
  CAMERA_NEEDS_ROLE_MESSAGE,
  CAMERA_REACTIVATE_FORBIDDEN_MESSAGE,
} from './cameras.service';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { createMockRepository } from '../test-utils/mock-repository';
import { encryptString } from '../utils/crypto.util';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

describe('CamerasService', () => {
  let service: CamerasService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CamerasService,
        {
          provide: getRepositoryToken(Camera),
          useValue: createMockRepository<Camera>(),
        },
        {
          provide: getRepositoryToken(Role),
          useValue: createMockRepository<Role>(),
        },
        { provide: TenantContextService, useValue: {} },
        { provide: MediamtxService, useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: WorkerNotifierService, useValue: {} },
      ],
    }).compile();

    service = await module.resolve<CamerasService>(CamerasService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROLE_1 = 'rrrrrrrr-0000-4000-8000-000000000001';
const ROLE_2 = 'rrrrrrrr-0000-4000-8000-000000000002';
const KNOWN_ROLES = [ROLE_1, ROLE_2];
/** Quien administra cámaras pero NO tiene `cameras.enable-ia` (p. ej. un Conserje con cameras.update). */
const WITHOUT_ENABLE_IA = { permissionNames: new Set(['cameras.update']) };
const WITH_ENABLE_IA = {
  permissionNames: new Set(['cameras.update', 'cameras.enable-ia']),
};
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };
const SUPER_ADMIN: TenantContext = { organizationId: null, isSuperAdmin: true };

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

/**
 * Fase 4 · P5.B: toda lectura o escritura de una cámara por id o mountPath
 * desde una request se acota al condominio del actor. Una cámara de otro
 * condominio responde 404, igual que una inexistente; el super-admin ve
 * todas.
 */
describe('CamerasService — aislamiento por condominio (P5.B)', () => {
  const previousKey = process.env.CAMERAS_ENCRYPTION_KEY;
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
  let roleFindBy: jest.Mock;
  let service: CamerasService;
  let faceFlag: string | undefined;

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

  function camera(overrides: Partial<Camera>): Camera {
    return {
      id: CAM_A,
      organizationId: ORG_A,
      name: 'Cámara',
      location: 'Portón',
      encryptedSourceUrl: encryptString('rtsp://admin:secreto@10.0.0.1/a'),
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
    };
  }

  beforeEach(() => {
    faceFlag = 'true';
    rows = [
      camera({ id: CAM_A, organizationId: ORG_A, mountPath: 'cam-a' }),
      camera({
        id: CAM_B,
        organizationId: ORG_B,
        mountPath: 'cam-b',
        encryptedSourceUrl: encryptString('rtsp://admin:otro@10.0.0.2/b'),
      }),
    ];
    repo = {
      findOne: jest.fn((options: { where: Where }) =>
        Promise.resolve(
          rows.find((row) => matchesWhere(row, options.where)) ?? null,
        ),
      ),
      save: jest.fn((entity: Camera) => Promise.resolve(entity)),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn((data: Partial<Camera>) => ({ ...data }) as Camera),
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
    roleFindBy = jest.fn((options: { id: FindOperator<string[]> }) =>
      Promise.resolve(
        options.id.value
          .filter((id) => KNOWN_ROLES.includes(id))
          .map((id) => Object.assign(new Role(), { id })),
      ),
    );
    service = new CamerasService(
      repo as unknown as Repository<Camera>,
      { findBy: roleFindBy } as unknown as Repository<Role>,
      tenantContext as unknown as TenantContextService,
      mediamtx as unknown as MediamtxService,
      undefined,
      workerNotifier as unknown as WorkerNotifierService,
      undefined,
      { get: () => faceFlag } as unknown as ConfigService,
    );
  });

  describe('POST /cameras: creación estricta (P5.C)', () => {
    const SOURCE = 'rtsp://admin:clave@10.0.0.9/stream';

    it('del actor: la cámara queda en SU condominio', async () => {
      await service.create({
        name: 'Portón Norte',
        sourceUrl: SOURCE,
        roleIds: [ROLE_1],
      });

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Portón Norte',
          organizationId: ORG_A,
        }),
      );
    });

    it('actor sin condominio -> 403 (no 500) sin guardar', async () => {
      tenantContext.getContext.mockResolvedValue({
        organizationId: null,
        isSuperAdmin: false,
      });

      await expect(
        service.create({
          name: 'Portón',
          sourceUrl: SOURCE,
          roleIds: [ROLE_1],
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('actor que no es super-admin y envía organizationId -> 403', async () => {
      await expect(
        service.create({
          name: 'Portón',
          sourceUrl: SOURCE,
          roleIds: [ROLE_1],
          organizationId: ORG_B,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('super-admin sin organizationId -> 400; con él -> la cámara queda en ese condominio', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);

      await expect(
        service.create({
          name: 'Portón',
          sourceUrl: SOURCE,
          roleIds: [ROLE_1],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(repo.save).not.toHaveBeenCalled();

      await service.create({
        name: 'Portón',
        sourceUrl: SOURCE,
        roleIds: [ROLE_1],
        organizationId: ORG_B,
      });
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORG_B }),
      );
      // `organizationId` no se copia por `Object.assign` del DTO: lo pone el servicio.
      const createdFrom = repo.create.mock.calls as Array<[Partial<Camera>]>;
      expect(createdFrom[createdFrom.length - 1][0]).not.toHaveProperty(
        'organizationId',
      );
    });
  });

  describe('GET /cameras/:id/source (credencial RTSP)', () => {
    it('cámara de otro condominio -> 404, sin devolver la URL', async () => {
      await expect(service.getDecryptedSourceUrl(CAM_B)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.getDecryptedSourceUrl('cam-b')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('cámara propia (por id o mountPath) -> URL descifrada', async () => {
      await expect(service.getDecryptedSourceUrl(CAM_A)).resolves.toBe(
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      await expect(service.getDecryptedSourceUrl('cam-a')).resolves.toBe(
        'rtsp://admin:secreto@10.0.0.1/a',
      );
    });

    it('la búsqueda lleva el condominio del actor', async () => {
      await service.getDecryptedSourceUrl(CAM_A);

      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: CAM_A, organizationId: ORG_A },
        }),
      );
    });

    it('super-admin: cualquier condominio', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);

      await expect(service.getDecryptedSourceUrl(CAM_B)).resolves.toBe(
        'rtsp://admin:otro@10.0.0.2/b',
      );
    });
  });

  it('has-source de otro condominio -> 404', async () => {
    await expect(service.hasSource(CAM_B)).rejects.toThrow(NotFoundException);
    await expect(service.hasSource(CAM_A)).resolves.toBe(true);
  });

  it('PATCH /cameras/:id de otro condominio -> 404 sin guardar ni notificar', async () => {
    await expect(service.update(CAM_B, { location: 'Otra' })).rejects.toThrow(
      NotFoundException,
    );
    expect(repo.save).not.toHaveBeenCalled();
    expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
  });

  it('PATCH /cameras/:id propia: guarda', async () => {
    await service.update(CAM_A, { location: 'Acceso norte' });

    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: CAM_A, location: 'Acceso norte' }),
    );
  });

  describe('PATCH con sourceUrl nueva: relanza los workers (E10)', () => {
    const OLD = 'rtsp://admin:secreto@10.0.0.1/a';
    const NEW = 'rtsp://admin:secreto@10.0.0.1/a-hd';

    it('LPR y Guardián activos: da de baja y registra de nuevo ambos con la URL nueva', async () => {
      rows[0].enableLpr = true;
      rows[0].enableGuardian = true;

      await service.update(CAM_A, { sourceUrl: NEW });

      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(CAM_A);
      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        NEW,
        'cam-a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
        NEW,
        'cam-a',
        'guardia',
      );
      const unregisterOrder =
        workerNotifier.unregisterCamera.mock.invocationCallOrder;
      const registerOrder =
        workerNotifier.registerCamera.mock.invocationCallOrder;
      expect(unregisterOrder[0]).toBeLessThan(registerOrder[0]);
      expect(unregisterOrder[1]).toBeLessThan(registerOrder[1]);
    });

    it('solo LPR activo: no toca el worker del Guardián', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { sourceUrl: NEW });

      expect(workerNotifier.unregisterCamera).toHaveBeenCalledTimes(2);
      // El segundo unregister es la baja habitual del Guardián apagado (ya existía).
      expect(workerNotifier.unregisterCamera).toHaveBeenLastCalledWith(
        `${CAM_A}_guardia`,
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledTimes(1);
    });

    it('la misma URL (o sin sourceUrl) no relanza ningún worker', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { sourceUrl: OLD });
      await service.update(CAM_A, { location: 'Acceso norte' });

      // Solo el register habitual; ninguna baja previa de la cámara LPR.
      expect(workerNotifier.unregisterCamera).not.toHaveBeenCalledWith(CAM_A);
      expect(workerNotifier.registerCamera).toHaveBeenCalledTimes(2);
    });

    it('sin LPR ni Guardián: no registra nada con la URL nueva', async () => {
      await service.update(CAM_A, { sourceUrl: NEW });

      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    });

    it('si el manager falla, el PATCH igual guarda y el log no incluye la URL', async () => {
      rows[0].enableLpr = true;
      workerNotifier.unregisterCamera.mockRejectedValue(
        new Error('manager caído'),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.update(CAM_A, { sourceUrl: NEW }),
      ).resolves.toBeDefined();

      expect(repo.save).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secreto');
      warn.mockRestore();
    });
  });

  describe('permiso de análisis (cameras.enable-ia)', () => {
    const SOURCE = 'rtsp://admin:clave@10.0.0.9/stream';
    const baseDto = { name: 'Portón', sourceUrl: SOURCE, roleIds: [ROLE_1] };

    it('crear: sin el permiso, encender patentes o Guardián -> 403 con mensaje claro y sin guardar', async () => {
      for (const flag of ['enableLpr', 'enableGuardian'] as const) {
        const attempt = service.create(
          { ...baseDto, [flag]: true },
          WITHOUT_ENABLE_IA,
        );
        await expect(attempt).rejects.toThrow(ForbiddenException);
        await expect(attempt).rejects.toThrow(
          CAMERA_ANALYSIS_FORBIDDEN_MESSAGE,
        );
      }
      expect(repo.save).not.toHaveBeenCalled();
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    });

    it('crear: sin el permiso solo se acepta ausente o false', async () => {
      await service.create(baseDto, WITHOUT_ENABLE_IA);
      await service.create(
        { ...baseDto, enableLpr: false, enableGuardian: false },
        WITHOUT_ENABLE_IA,
      );

      expect(repo.save).toHaveBeenCalledTimes(2);
    });

    it('crear: con el permiso puede encenderlos', async () => {
      await service.create({ ...baseDto, enableLpr: true }, WITH_ENABLE_IA);

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ enableLpr: true }),
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalled();
    });

    it('editar: sin el permiso, cambiar un flag (encender O apagar) -> 403 sin guardar ni avisar', async () => {
      rows[0].enableGuardian = true;

      await expect(
        service.update(CAM_A, { enableLpr: true }, WITHOUT_ENABLE_IA),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.update(CAM_A, { enableGuardian: false }, WITHOUT_ENABLE_IA),
      ).rejects.toThrow(CAMERA_ANALYSIS_FORBIDDEN_MESSAGE);

      expect(repo.save).not.toHaveBeenCalled();
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
    });

    it('editar: enviar el mismo valor que ya tiene la cámara no es un cambio', async () => {
      rows[0].enableLpr = true;
      rows[0].enableGuardian = false;

      await expect(
        service.update(
          CAM_A,
          { enableLpr: true, enableGuardian: false, location: 'Nueva' },
          WITHOUT_ENABLE_IA,
        ),
      ).resolves.toBeDefined();
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ location: 'Nueva' }),
      );
    });

    it('editar: sin tocar los flags, o con el permiso, pasa', async () => {
      await service.update(CAM_A, { location: 'Otra' }, WITHOUT_ENABLE_IA);
      await service.update(CAM_A, { enableLpr: true }, WITH_ENABLE_IA);

      expect(repo.save).toHaveBeenCalledTimes(2);
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        expect.any(String),
        'cam-a',
      );
    });
  });

  describe('roles: una cámara no puede quedar sin roles', () => {
    const SOURCE = 'rtsp://admin:clave@10.0.0.9/stream';

    it.each([[undefined], [[]]])(
      'crear con roleIds=%j -> 400 con mensaje claro y sin guardar',
      async (roleIds) => {
        const attempt = service.create({
          name: 'Portón',
          sourceUrl: SOURCE,
          roleIds: roleIds as unknown as string[],
        });

        await expect(attempt).rejects.toThrow(BadRequestException);
        await expect(attempt).rejects.toThrow(CAMERA_NEEDS_ROLE_MESSAGE);
        expect(repo.save).not.toHaveBeenCalled();
      },
    );

    it('crear con un rol inexistente -> 400 sin guardar (la validación de existencia se mantiene)', async () => {
      await expect(
        service.create({
          name: 'Portón',
          sourceUrl: SOURCE,
          roleIds: [ROLE_1, 'rrrrrrrr-0000-4000-8000-0000000000ff'],
        }),
      ).rejects.toThrow('Algunos roles no existen');
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('crear con roles válidos los asigna', async () => {
      await service.create({
        name: 'Portón',
        sourceUrl: SOURCE,
        roleIds: [ROLE_1, ROLE_2],
      });

      const saved = (repo.save.mock.calls as Array<[Camera]>)[0][0];
      expect(saved.roles.map((role) => role.id)).toEqual([ROLE_1, ROLE_2]);
    });

    it('editar con roleIds vacío -> 400 sin guardar', async () => {
      rows[0].roles = [Object.assign(new Role(), { id: ROLE_1 })];

      const attempt = service.update(CAM_A, { roleIds: [] });

      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(attempt).rejects.toThrow(CAMERA_NEEDS_ROLE_MESSAGE);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('editar sin roleIds conserva los roles; con roleIds los reemplaza', async () => {
      rows[0].roles = [Object.assign(new Role(), { id: ROLE_1 })];

      await service.update(CAM_A, { location: 'Otra' });
      expect(
        (repo.save.mock.calls as Array<[Camera]>)[0][0].roles.map((r) => r.id),
      ).toEqual([ROLE_1]);

      await service.update(CAM_A, { roleIds: [ROLE_2] });
      expect(
        (repo.save.mock.calls as Array<[Camera]>)[1][0].roles.map((r) => r.id),
      ).toEqual([ROLE_2]);
    });

    it('editar con un rol inexistente -> 400 sin guardar', async () => {
      await expect(
        service.update(CAM_A, {
          roleIds: ['rrrrrrrr-0000-4000-8000-0000000000ff'],
        }),
      ).rejects.toThrow('Algunos roles no existen');
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('desactivar corta todo (PATCH active=false)', () => {
    beforeEach(() => {
      process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
    });
    afterEach(() => {
      delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;
      delete process.env.CAMERAS_PREVIEW_SUB_STREAM;
    });

    it('activa -> inactiva: no re-registra, da de baja ambos workers y el path, y marca la cámara sin registrar', async () => {
      rows[0].enableLpr = true;
      rows[0].enableGuardian = true;

      await service.update(CAM_A, { active: false });

      const saved = (repo.save.mock.calls as Array<[Camera]>)[0][0];
      expect(saved.active).toBe(false);
      expect(saved.registeredInMediamtx).toBe(false);
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(CAM_A);
      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
      );
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
    });

    it('desactivar y renombrar a la vez: desregistra el path que estaba registrado', async () => {
      await service.update(CAM_A, { active: false, name: 'Otro nombre' });

      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
    });

    it('si el manager o MediaMTX fallan al desactivar, igual guarda', async () => {
      workerNotifier.unregisterCamera.mockRejectedValue(new Error('caído'));
      mediamtx.deregisterSource.mockRejectedValue(new Error('caído'));
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        service.update(CAM_A, { active: false }),
      ).resolves.toBeDefined();

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ active: false }),
      );
      warn.mockRestore();
    });

    it('ya inactiva y sigue inactiva: edita sin tocar MediaMTX ni los workers', async () => {
      rows[0].active = false;
      rows[0].registeredInMediamtx = false;
      rows[0].enableLpr = true;

      await service.update(CAM_A, { location: 'Otra', name: 'Otro nombre' });

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ location: 'Otra', active: false }),
      );
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
    });

    it('inactiva -> activa: el flujo normal la vuelve a registrar (MediaMTX y workers)', async () => {
      rows[0].active = false;
      rows[0].registeredInMediamtx = false;
      rows[0].enableLpr = true;

      await service.update(CAM_A, { active: true });

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalled();
    });

    it('sigue activa: se registra como siempre', async () => {
      await service.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
    });
  });

  describe('mountPath solo cambia si el nombre cambió de verdad', () => {
    beforeEach(() => {
      process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
    });
    afterEach(() => {
      delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;
      delete process.env.CAMERAS_PREVIEW_SUB_STREAM;
    });

    it('reenviar el mismo nombre no mueve el mountPath ni el path de MediaMTX', async () => {
      // `cam-a` no es el slug de "Cámara" (`camara`): antes se regeneraba igual.
      await service.update(CAM_A, { name: 'Cámara', location: 'Otra' });

      const saved = (repo.save.mock.calls as Array<[Camera]>)[0][0];
      expect(saved.mountPath).toBe('cam-a');
      expect(mediamtx.deregisterSource).not.toHaveBeenCalled();
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a',
        expect.any(String),
      );
    });

    it('sin name tampoco lo toca', async () => {
      await service.update(CAM_A, { location: 'Otra' });

      expect((repo.save.mock.calls as Array<[Camera]>)[0][0].mountPath).toBe(
        'cam-a',
      );
    });

    it('un nombre distinto regenera el mountPath y reubica el path en MediaMTX', async () => {
      await service.update(CAM_A, { name: 'Portón Sur' });

      const saved = (repo.save.mock.calls as Array<[Camera]>)[0][0];
      expect(saved.mountPath).toBe('porton-sur');
      expect(mediamtx.deregisterSource).toHaveBeenCalledWith('cam-a');
      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'porton-sur',
        expect.any(String),
      );
    });
  });

  describe('cámara desactivada: registro manual y flags de análisis', () => {
    beforeEach(() => {
      rows[0].active = false;
      rows[0].registeredInMediamtx = false;
    });

    it('POST :id/register: no registra el path ni avisa a workers y explica por qué', async () => {
      rows[0].enableLpr = true;

      await expect(
        service.registerInMediamtxWithReason(CAM_A),
      ).resolves.toEqual({
        registered: false,
        reason: CAMERA_INACTIVE_REGISTER_REASON,
      });
      await expect(service.registerInMediamtx(CAM_A)).resolves.toBe(false);

      expect(mediamtx.registerSource).not.toHaveBeenCalled();
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('POST :id/register de una cámara activa sigue registrando', async () => {
      rows[0].active = true;

      await expect(
        service.registerInMediamtxWithReason(CAM_A),
      ).resolves.toEqual({ registered: true });
      expect(mediamtx.registerSource).toHaveBeenCalled();
    });

    it('enable-lpr: guarda el valor pero NO registra el worker', async () => {
      await service.updateLprStatus(CAM_A, true);

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ enableLpr: true }),
      );
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    });

    it('enable-guardian: guarda el valor pero NO registra el worker', async () => {
      await service.updateGuardianStatus(CAM_A, true);

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ enableGuardian: true }),
      );
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
    });

    it('apagar el análisis de una cámara desactivada sigue dando de baja el worker', async () => {
      await service.updateLprStatus(CAM_A, false);
      await service.updateGuardianStatus(CAM_A, false);

      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(CAM_A);
      expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
      );
    });

    it('en una cámara ACTIVA enable-lpr y enable-guardian registran como siempre', async () => {
      rows[0].active = true;

      await service.updateLprStatus(CAM_A, true);
      await service.updateGuardianStatus(CAM_A, true);

      expect(workerNotifier.registerCamera).toHaveBeenCalledTimes(2);
    });
  });

  describe('reactivar una cámara (active false -> true)', () => {
    beforeEach(() => {
      rows[0].active = false;
      rows[0].registeredInMediamtx = false;
    });

    it.each([
      ['Patentes', { enableLpr: true }],
      ['Guardián', { enableGuardian: true }],
    ])(
      'con %s encendido y sin cameras.enable-ia -> 403 con el mensaje claro y sin guardar',
      async (_name, flags) => {
        Object.assign(rows[0], flags);

        const attempt = service.update(
          CAM_A,
          { active: true },
          WITHOUT_ENABLE_IA,
        );

        await expect(attempt).rejects.toThrow(ForbiddenException);
        await expect(attempt).rejects.toThrow(
          CAMERA_REACTIVATE_FORBIDDEN_MESSAGE,
        );
        expect(repo.save).not.toHaveBeenCalled();
        expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      },
    );

    it('con el permiso, reactiva', async () => {
      rows[0].enableLpr = true;

      await service.update(CAM_A, { active: true }, WITH_ENABLE_IA);

      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ active: true }),
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalled();
    });

    it('sin análisis encendido basta cameras.update', async () => {
      await expect(
        service.update(CAM_A, { active: true }, WITHOUT_ENABLE_IA),
      ).resolves.toBeDefined();
    });

    it('desactivar solo pide cameras.update, aunque tenga análisis encendido', async () => {
      rows[0].active = true;
      rows[0].enableLpr = true;

      await expect(
        service.update(CAM_A, { active: false }, WITHOUT_ENABLE_IA),
      ).resolves.toBeDefined();
    });

    it('seguir activa (active:true sobre una activa) con análisis no pide el permiso', async () => {
      rows[0].active = true;
      rows[0].enableLpr = true;

      await expect(
        service.update(
          CAM_A,
          { active: true, location: 'x' },
          WITHOUT_ENABLE_IA,
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('reactivar con CAMERAS_STRICT_REGISTRATION=true', () => {
    let queryRunner: {
      connect: jest.Mock;
      startTransaction: jest.Mock;
      commitTransaction: jest.Mock;
      rollbackTransaction: jest.Mock;
      release: jest.Mock;
      manager: { save: jest.Mock };
    };
    let strictService: CamerasService;

    beforeEach(() => {
      process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.CAMERAS_STRICT_REGISTRATION = 'true';
      queryRunner = {
        connect: jest.fn().mockResolvedValue(undefined),
        startTransaction: jest.fn().mockResolvedValue(undefined),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        rollbackTransaction: jest.fn().mockResolvedValue(undefined),
        release: jest.fn().mockResolvedValue(undefined),
        manager: { save: jest.fn((entity: Camera) => Promise.resolve(entity)) },
      };
      strictService = new CamerasService(
        repo as unknown as Repository<Camera>,
        { findBy: roleFindBy } as unknown as Repository<Role>,
        tenantContext as unknown as TenantContextService,
        mediamtx as unknown as MediamtxService,
        {
          createQueryRunner: () => queryRunner,
        } as unknown as DataSource,
        workerNotifier as unknown as WorkerNotifierService,
      );
      rows[0].active = false;
      rows[0].registeredInMediamtx = false;
      rows[0].enableLpr = true;
      rows[0].enableGuardian = true;
    });
    afterEach(() => {
      delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;
      delete process.env.CAMERAS_PREVIEW_SUB_STREAM;
      delete process.env.CAMERAS_STRICT_REGISTRATION;
    });

    it('registra el path en MediaMTX y avisa a los workers según los flags, sin cambio de fuente', async () => {
      await strictService.update(CAM_A, { active: true });

      expect(mediamtx.registerSource).toHaveBeenCalledWith(
        'cam-a',
        'rtsp://admin:secreto@10.0.0.1/a',
      );
      expect(queryRunner.manager.save).toHaveBeenCalledWith(
        expect.objectContaining({ registeredInMediamtx: true }),
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        CAM_A,
        expect.any(String),
        'cam-a',
      );
      expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
        `${CAM_A}_guardia`,
        expect.any(String),
        'cam-a',
        'guardia',
      );
    });

    it('una edición que no reactiva ni cambia la fuente no vuelve a registrar el path', async () => {
      rows[0].active = true;

      await strictService.update(CAM_A, { location: 'Otra' });

      expect(mediamtx.registerSource).not.toHaveBeenCalled();
    });
  });

  it('DELETE /cameras/:id de otro condominio -> 404 sin borrar', async () => {
    await expect(service.remove(CAM_B)).rejects.toThrow(NotFoundException);
    expect(repo.delete).not.toHaveBeenCalled();
    expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
  });

  it('DELETE /cameras/:id propia: borra ESA cámara', async () => {
    await service.remove(CAM_A);

    expect(repo.delete).toHaveBeenCalledWith(CAM_A);
  });

  it('DELETE /cameras/:id desregistra el worker LPR Y el del Guardián (`<id>_guardia`)', async () => {
    await service.remove(CAM_A);

    expect(workerNotifier.unregisterCamera).toHaveBeenCalledTimes(2);
    expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(CAM_A);
    expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(
      `${CAM_A}_guardia`,
    );
  });

  it('DELETE /cameras/:id: si falla desregistrar el LPR igual desregistra el Guardián y borra (best-effort)', async () => {
    workerNotifier.unregisterCamera.mockImplementation((id: string) =>
      id === CAM_A
        ? Promise.reject(new Error('worker manager caído'))
        : Promise.resolve(undefined),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await expect(service.remove(CAM_A)).resolves.toEqual({
      message: 'Cámara eliminada',
    });

    expect(workerNotifier.unregisterCamera).toHaveBeenCalledWith(
      `${CAM_A}_guardia`,
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('DELETE /cameras/:id: si falla desregistrar el Guardián la cámara se borra igual', async () => {
    workerNotifier.unregisterCamera.mockImplementation((id: string) =>
      id.endsWith('_guardia')
        ? Promise.reject(new Error('worker manager caído'))
        : Promise.resolve(undefined),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await expect(service.remove(CAM_A)).resolves.toBeDefined();

    expect(repo.delete).toHaveBeenCalledWith(CAM_A);
    warn.mockRestore();
  });

  it('POST /cameras/:id/register de otro condominio -> 404 sin registrar en MediaMTX', async () => {
    await expect(service.registerInMediamtx(CAM_B)).rejects.toThrow(
      NotFoundException,
    );
    expect(mediamtx.registerSource).not.toHaveBeenCalled();
  });

  it('enable-lpr / enable-guardian / zones de otro condominio -> 404 sin guardar', async () => {
    await expect(service.updateLprStatus(CAM_B, true)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.updateGuardianStatus(CAM_B, true)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.updateGuardianZones(CAM_B, [])).rejects.toThrow(
      NotFoundException,
    );
    expect(repo.save).not.toHaveBeenCalled();
    expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
  });

  it('zones propias (Fase 4 · P9): guarda JSON plano con solo x e y', async () => {
    // Un punto que no es un objeto plano (como una instancia del DTO).
    const point = Object.create({ heredado: 1 }) as { x: number; y: number };
    point.x = 0.1;
    point.y = 0.2;

    // Formato legacy ([[{x,y}]]): se guarda normalizado a `intrusion`.
    const result = await service.updateGuardianZones(CAM_A, [
      [point, { x: 0.9, y: 0.2 }, { x: 0.5, y: 0.8 }],
    ]);

    const saved = (repo.save.mock.calls[0] as [Camera])[0];
    expect(saved.id).toBe(CAM_A);
    expect(saved.guardianZones).toEqual([
      {
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.9, y: 0.2 },
          { x: 0.5, y: 0.8 },
        ],
        type: 'intrusion',
      },
    ]);
    expect(Object.getPrototypeOf(saved.guardianZones?.[0].points[0])).toBe(
      Object.prototype,
    );
    expect(result).toEqual({
      id: CAM_A,
      name: 'Cámara',
      guardianZones: saved.guardianZones,
    });
  });

  it('zones en formato nuevo: conserva type y loiterSeconds, solo x/y en los puntos', async () => {
    await service.updateGuardianZones(CAM_A, [
      {
        points: [
          { x: 0.1, y: 0.2, extra: 1 },
          { x: 0.9, y: 0.2 },
          { x: 0.5, y: 0.8 },
        ],
        type: 'loitering',
        loiterSeconds: 45,
      },
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
    ]);

    const saved = (repo.save.mock.calls[0] as [Camera])[0];
    expect(saved.guardianZones).toEqual([
      {
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.9, y: 0.2 },
          { x: 0.5, y: 0.8 },
        ],
        type: 'loitering',
        loiterSeconds: 45,
      },
      {
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
        ],
        type: 'intrusion',
      },
    ]);
  });

  describe('guardianPassageLine (bitácora peatonal)', () => {
    const LINE = {
      from: { x: 0.3, y: 0.6 },
      to: { x: 0.7, y: 0.6 },
      exitSide: 'left',
    } as const;

    it('guarda la línea en SU cámara como JSON plano y devuelve lo guardado', async () => {
      // Puntos con prototipo ajeno (como las instancias del DTO).
      const point = Object.create({ heredado: 1 }) as { x: number; y: number };
      point.x = 0.3;
      point.y = 0.6;

      const result = await service.updateGuardianPassageLine(CAM_A, {
        ...LINE,
        from: point,
      });

      const saved = (repo.save.mock.calls[0] as [Camera])[0];
      expect(saved.id).toBe(CAM_A);
      expect(saved.guardianPassageLine).toEqual(LINE);
      expect(Object.getPrototypeOf(saved.guardianPassageLine?.from)).toBe(
        Object.prototype,
      );
      expect(result).toEqual({
        id: CAM_A,
        name: 'Cámara',
        guardianPassageLine: LINE,
      });
    });

    it('null la quita (la cámara deja de llevar bitácora)', async () => {
      rows[0].guardianPassageLine = { ...LINE };

      const result = await service.updateGuardianPassageLine(CAM_A, null);

      expect(
        (repo.save.mock.calls[0] as [Camera])[0].guardianPassageLine,
      ).toBeNull();
      expect(result.guardianPassageLine).toBeNull();
    });

    it('no toca al worker manager ni a MediaMTX (el worker la recoge por pull)', async () => {
      await service.updateGuardianPassageLine(CAM_A, { ...LINE });

      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
    });

    it('cámara de otro condominio o inexistente -> 404 sin guardar', async () => {
      await expect(
        service.updateGuardianPassageLine(CAM_B, { ...LINE }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.updateGuardianPassageLine('no-existe', null),
      ).rejects.toThrow(NotFoundException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('un fallo de la BD no filtra el detalle: 500 genérico', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      repo.save.mockRejectedValueOnce(new Error('conexión caída: secreto'));

      await expect(
        service.updateGuardianPassageLine(CAM_A, { ...LINE }),
      ).rejects.toMatchObject({
        message: 'Error al guardar la línea de paso',
      });
      error.mockRestore();
    });

    it('las lecturas de cámara incluyen guardianPassageLine (la entidad completa)', async () => {
      rows[0].guardianPassageLine = { ...LINE };

      const one = await service.findOne(CAM_A);

      expect(one.guardianPassageLine).toEqual(LINE);
    });
  });

  describe('guardianFaceMode (módulo de rostro del Guardián)', () => {
    const WITH_MANAGE = {
      permissionNames: new Set(['cameras.enable-ia', 'biometrics.manage']),
    };
    const WITHOUT_MANAGE = { permissionNames: new Set(['cameras.enable-ia']) };

    it('shadow exige ADEMÁS biometrics.manage: sin él 403 y no cambia nada', async () => {
      await expect(
        service.updateGuardianFace(CAM_A, 'shadow', WITHOUT_MANAGE),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('shadow sin actor falla cerrado (403)', async () => {
      await expect(
        service.updateGuardianFace(CAM_A, 'shadow'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('shadow con el interruptor FACE_ENROLLMENT_ENABLED apagado (o sin definir): 409 y no cambia nada', async () => {
      for (const flag of ['false', undefined]) {
        faceFlag = flag;
        await expect(
          service.updateGuardianFace(CAM_A, 'shadow', WITH_MANAGE),
        ).rejects.toBeInstanceOf(ConflictException);
      }
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('con el interruptor apagado se puede bajar de shadow a bestshot/off', async () => {
      faceFlag = 'false';
      rows[0].guardianFaceMode = 'shadow';

      await expect(
        service.updateGuardianFace(CAM_A, 'bestshot', WITHOUT_MANAGE),
      ).resolves.toMatchObject({ guardianFaceMode: 'bestshot' });
    });

    it('la falta de permiso (403) se responde antes que el interruptor apagado (409)', async () => {
      faceFlag = 'false';

      await expect(
        service.updateGuardianFace(CAM_A, 'shadow', WITHOUT_MANAGE),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('shadow con biometrics.manage se guarda', async () => {
      const result = await service.updateGuardianFace(
        CAM_A,
        'shadow',
        WITH_MANAGE,
      );

      expect(result.guardianFaceMode).toBe('shadow');
    });

    it('bajar de shadow a bestshot u off solo exige lo de siempre (sin biometrics.manage) y no toca los resultados guardados', async () => {
      rows[0].guardianFaceMode = 'shadow';

      await expect(
        service.updateGuardianFace(CAM_A, 'bestshot', WITHOUT_MANAGE),
      ).resolves.toMatchObject({ guardianFaceMode: 'bestshot' });
      await expect(
        service.updateGuardianFace(CAM_A, 'off', WITHOUT_MANAGE),
      ).resolves.toMatchObject({ guardianFaceMode: 'off' });
    });

    it('guarda el nivel en SU cámara y devuelve lo guardado', async () => {
      const result = await service.updateGuardianFace(CAM_A, 'bestshot');

      const saved = (repo.save.mock.calls[0] as [Camera])[0];
      expect(saved.id).toBe(CAM_A);
      expect(saved.guardianFaceMode).toBe('bestshot');
      expect(result).toEqual({
        id: CAM_A,
        name: 'Cámara',
        guardianFaceMode: 'bestshot',
      });
    });

    it('off lo apaga de nuevo', async () => {
      rows[0].guardianFaceMode = 'bestshot';

      const result = await service.updateGuardianFace(CAM_A, 'off');

      expect(result.guardianFaceMode).toBe('off');
    });

    it('no toca al worker manager ni a MediaMTX (el worker lo recoge por pull)', async () => {
      await service.updateGuardianFace(CAM_A, 'bestshot');

      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
    });

    it('cámara de otro condominio o inexistente -> 404 sin guardar', async () => {
      await expect(
        service.updateGuardianFace(CAM_B, 'bestshot'),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.updateGuardianFace('no-existe', 'bestshot'),
      ).rejects.toThrow(NotFoundException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('un fallo de la BD no filtra el detalle: 500 genérico', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      repo.save.mockRejectedValueOnce(new Error('conexión caída: secreto'));

      await expect(
        service.updateGuardianFace(CAM_A, 'bestshot'),
      ).rejects.toMatchObject({
        message: 'Error al guardar el nivel de rostro',
      });
      error.mockRestore();
    });

    it('las lecturas de cámara incluyen guardianFaceMode (la entidad completa)', async () => {
      rows[0].guardianFaceMode = 'bestshot';

      const one = await service.findOne(CAM_A);

      expect(one.guardianFaceMode).toBe('bestshot');
    });
  });

  describe('lprSettings (plan LPR por cámara, F2)', () => {
    const SETTINGS = {
      action: 'register',
      direction: 'both',
      detectorImgsz: 1920,
      sampleFps: 8,
    } as const;

    it('updateLprSettings: guarda en SU cámara, devuelve lo guardado y NO toca al worker manager ni a MediaMTX', async () => {
      const result = await service.updateLprSettings(
        CAM_A,
        Object.assign(new UpdateLprSettingsDto(), SETTINGS),
      );

      const saved = (repo.save.mock.calls[0] as [Camera])[0];
      expect(saved.id).toBe(CAM_A);
      expect(saved.lprSettings).toEqual(SETTINGS);
      expect(result).toEqual({
        id: CAM_A,
        name: 'Cámara',
        enableLpr: false,
        lprSettings: SETTINGS,
      });
      expect(workerNotifier.registerCamera).not.toHaveBeenCalled();
      expect(workerNotifier.unregisterCamera).not.toHaveBeenCalled();
      expect(mediamtx.registerSource).not.toHaveBeenCalled();
    });

    it('directionLine: se guarda tal cual y el worker la lee en GET lpr-settings', async () => {
      const directionLine = {
        from: { x: 0.2, y: 0.7 },
        to: { x: 0.85, y: 0.75 },
        exitSide: 'left',
      } as const;

      await service.updateLprSettings(
        CAM_A,
        Object.assign(new UpdateLprSettingsDto(), {
          action: 'register',
          directionLine,
        }),
      );

      const saved = (repo.save.mock.calls[0] as [Camera])[0];
      expect(saved.lprSettings).toEqual({ action: 'register', directionLine });
      await expect(
        service.getLprSettingsForOrganization(CAM_A, ORG_A),
      ).resolves.toMatchObject({
        cameraId: CAM_A,
        lprSettings: { action: 'register', directionLine },
      });
    });

    it('al guardar con countsTraffic encendido agenda el recálculo de cruces; apagado, no', async () => {
      const schedule = jest.fn();
      Object.assign(service, { crossingRecount: { schedule } });
      const patch = (countsTraffic: boolean) =>
        service.updateLprSettings(
          CAM_A,
          Object.assign(new UpdateLprSettingsDto(), { countsTraffic }),
        );

      await patch(false);
      expect(schedule).not.toHaveBeenCalled();
      await patch(true);
      expect(schedule).toHaveBeenCalledWith(CAM_A);
    });

    it('updateLprSettings con {} resetea a null', async () => {
      rows[0].lprSettings = { ...SETTINGS };

      const result = await service.updateLprSettings(
        CAM_A,
        new UpdateLprSettingsDto(),
      );

      expect((repo.save.mock.calls[0] as [Camera])[0].lprSettings).toBeNull();
      expect(result.lprSettings).toBeNull();
    });

    it('cámara de otro condominio -> 404 sin guardar (update y get)', async () => {
      await expect(
        service.updateLprSettings(CAM_B, new UpdateLprSettingsDto()),
      ).rejects.toThrow(NotFoundException);
      await expect(service.getLprSettings(CAM_B)).rejects.toThrow(
        NotFoundException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('getLprSettings: devuelve la configuración (null si no hay) sin la URL de origen', async () => {
      const empty = await service.getLprSettings(CAM_A);
      expect(empty).toEqual({
        id: CAM_A,
        name: 'Cámara',
        enableLpr: false,
        lprSettings: null,
      });

      rows[0].lprSettings = { ...SETTINGS };
      const set = await service.getLprSettings(CAM_A);
      expect(set.lprSettings).toEqual(SETTINGS);
      expect(JSON.stringify(set)).not.toContain('rtsp');
    });

    it('getLprSettingsForOrganization: contrato exacto y 404 para otra organización', async () => {
      rows[0].lprSettings = { ...SETTINGS };
      rows[0].enableLpr = true;

      await expect(
        service.getLprSettingsForOrganization('cam-a', ORG_A),
      ).resolves.toEqual({
        cameraId: CAM_A,
        enableLpr: true,
        lprSettings: SETTINGS,
      });
      await expect(
        service.getLprSettingsForOrganization(CAM_A, ORG_B),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getLprSettingsForOrganization(CAM_B, ORG_A),
      ).rejects.toThrow(NotFoundException);
    });
  });

  it('enable-lpr propia: guarda y notifica al worker con la URL de ESA cámara', async () => {
    await service.updateLprStatus(CAM_A, true);

    expect(workerNotifier.registerCamera).toHaveBeenCalledWith(
      CAM_A,
      'rtsp://admin:secreto@10.0.0.1/a',
      'cam-a',
    );
  });

  describe('getMountPath (WHEP)', () => {
    it('resuelve por id el mountPath de la cámara propia', async () => {
      await expect(service.getMountPath(CAM_A)).resolves.toBe('cam-a');
    });

    it('cámara de otro condominio o inexistente -> 404 (ya no cae al string crudo)', async () => {
      await expect(service.getMountPath('cam-b')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.getMountPath('cualquier/path')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  it('variantes internas sin actor: getDecryptedSourceUrlForOrganization usa el condominio EXPLÍCITO', async () => {
    await expect(
      service.getDecryptedSourceUrlForOrganization(CAM_B, ORG_A),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.getDecryptedSourceUrlForOrganization(CAM_B, ORG_B),
    ).resolves.toBe('rtsp://admin:otro@10.0.0.2/b');
    expect(tenantContext.getContext).not.toHaveBeenCalled();
  });
});
