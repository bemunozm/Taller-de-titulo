import { Test, TestingModule } from '@nestjs/testing';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import type { Role } from './entities/role.entity';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import { roleAuditSnapshot } from '../audit/audit-snapshots';
import { handlerMetadata } from '../test-utils/handler-metadata';
import type { AuditableOptions } from '../audit/decorators/auditable.decorator';

const PLATFORM_ACTOR = {
  userId: 'user-admin',
  organizationId: 'org-1',
  isSuperAdmin: false,
  permissionNames: new Set<string>(),
} as TenantActor;

const ACTOR = {
  userId: 'user-super',
  organizationId: null,
  isSuperAdmin: true,
  permissionNames: new Set<string>(),
} as TenantActor;

const ROLE = {
  id: 'role-1',
  name: 'Jardinero',
  description: 'Áreas verdes',
  permissions: [{ name: 'visits.read' }, { name: 'cameras.read' }],
} as unknown as Role;

describe('RolesController', () => {
  let controller: RolesController;
  let service: {
    findAll: jest.Mock;
    getRole: jest.Mock;
    findOne: jest.Mock;
    findWithDeleted: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    updateRolePermissions: jest.Mock;
    remove: jest.Mock;
    restore: jest.Mock;
  };

  beforeEach(async () => {
    service = {
      findAll: jest.fn().mockResolvedValue([]),
      getRole: jest.fn().mockResolvedValue(ROLE),
      findOne: jest.fn().mockResolvedValue(ROLE),
      findWithDeleted: jest.fn().mockResolvedValue(ROLE),
      create: jest.fn().mockResolvedValue(ROLE),
      update: jest.fn().mockResolvedValue(ROLE),
      updateRolePermissions: jest.fn().mockResolvedValue({}),
      remove: jest.fn().mockResolvedValue({ deleted: true }),
      restore: jest.fn().mockResolvedValue(ROLE),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [RolesController],
      providers: [{ provide: RolesService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthorizationGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<RolesController>(RolesController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('GET /roles pasa el alcance del actor y ?deleted', async () => {
    await controller.findAll({ deleted: 'only' }, ACTOR);

    expect(service.findAll).toHaveBeenCalledWith(ACTOR, { deleted: 'only' });
  });

  it('GET /roles/:id devuelve el rol con conteos', async () => {
    await controller.findOne('role-1', ACTOR);

    expect(service.getRole).toHaveBeenCalledWith('role-1', ACTOR);
  });

  describe('auditoría: valor anterior del rol', () => {
    const SNAPSHOT = {
      id: 'role-1',
      name: 'Jardinero',
      description: 'Áreas verdes',
      permissions: ['cameras.read', 'visits.read'],
    };

    it('PATCH fija request.oldValue (nombre, descripción, permisos por nombre) ANTES del cambio', async () => {
      const request: { oldValue?: unknown } = {};
      service.update.mockImplementation(() => {
        expect(request.oldValue).toEqual(SNAPSHOT);
        return Promise.resolve(ROLE);
      });

      await controller.update('role-1', { name: 'Otro' }, ACTOR, request);

      expect(service.update).toHaveBeenCalledWith(
        'role-1',
        { name: 'Otro' },
        ACTOR,
      );
    });

    it('PUT /:id/permissions fija request.oldValue', async () => {
      const request: { oldValue?: unknown } = {};

      await controller.updateRolePermissions(
        'role-1',
        { permissionIds: [] },
        ACTOR,
        request,
      );

      expect(request.oldValue).toEqual(SNAPSHOT);
      expect(service.updateRolePermissions).toHaveBeenCalledWith(
        'role-1',
        [],
        ACTOR,
      );
    });

    it('DELETE fija request.oldValue', async () => {
      const request: { oldValue?: unknown } = {};

      await controller.remove('role-1', ACTOR, request);

      expect(request.oldValue).toEqual(SNAPSHOT);
      expect(service.remove).toHaveBeenCalledWith('role-1', ACTOR);
    });

    it('un rol sin descripción se audita con description null', async () => {
      service.findOne.mockResolvedValue({ ...ROLE, description: undefined });
      const request: { oldValue?: unknown } = {};

      await controller.remove('role-1', ACTOR, request);

      expect(request.oldValue).toMatchObject({ description: null });
    });
  });

  describe('auditoría: oldValue y newValue con la misma forma', () => {
    const auditableOf = (method: keyof RolesController): AuditableOptions =>
      handlerMetadata(
        RolesController,
        method,
        AUDITABLE_KEY,
      ) as AuditableOptions;

    it.each(['create', 'update', 'updateRolePermissions', 'restore'] as const)(
      '%s guarda el newValue como instantánea del rol',
      (method) => {
        expect(auditableOf(method)).toMatchObject({
          captureResponse: true,
          snapshot: roleAuditSnapshot,
        });
      },
    );

    it.each(['update', 'updateRolePermissions', 'remove', 'restore'] as const)(
      '%s guarda el oldValue',
      (method) => {
        expect(auditableOf(method)).toMatchObject({ captureOldValue: true });
      },
    );

    it('la instantánea de la respuesta de PATCH (permisos como objetos) iguala la forma del oldValue', () => {
      const response = {
        ...ROLE,
        permissions: [
          { id: 'p2', name: 'visits.read', module: 'visits' },
          { id: 'p1', name: 'cameras.read', module: 'cameras' },
        ],
        userCount: 3,
        cameraCount: 1,
        isSystem: false,
      };

      expect(roleAuditSnapshot(response)).toEqual(roleAuditSnapshot(ROLE));
    });

    it('la respuesta de PUT /permissions ({ message, role }) también se reduce al mismo formato', () => {
      expect(
        roleAuditSnapshot({ message: 'ok', role: { ...ROLE, userCount: 2 } }),
      ).toEqual({
        id: 'role-1',
        name: 'Jardinero',
        description: 'Áreas verdes',
        permissions: ['cameras.read', 'visits.read'],
      });
    });

    it('restaurar lee el estado previo también si el rol está eliminado', async () => {
      const request: { oldValue?: unknown } = {};

      await controller.restore('role-1', ACTOR, request);

      expect(service.findWithDeleted).toHaveBeenCalledWith('role-1');
      expect(request.oldValue).toEqual({
        id: 'role-1',
        name: 'Jardinero',
        description: 'Áreas verdes',
        permissions: ['cameras.read', 'visits.read'],
      });
      expect(service.restore).toHaveBeenCalledWith('role-1', ACTOR);
    });
  });

  describe('orden de chequeos: 403 antes que 404', () => {
    it.each([
      [
        'update',
        (request: { oldValue?: unknown }) =>
          controller.update('nope', { name: 'X' }, PLATFORM_ACTOR, request),
        'update',
      ],
      [
        'updateRolePermissions',
        (request: { oldValue?: unknown }) =>
          controller.updateRolePermissions(
            'nope',
            { permissionIds: [] },
            PLATFORM_ACTOR,
            request,
          ),
        'updateRolePermissions',
      ],
      [
        'remove',
        (request: { oldValue?: unknown }) =>
          controller.remove('nope', PLATFORM_ACTOR, request),
        'remove',
      ],
      [
        'restore',
        (request: { oldValue?: unknown }) =>
          controller.restore('nope', PLATFORM_ACTOR, request),
        'restore',
      ],
    ])(
      '%s: quien no es super-admin no dispara lecturas del rol (la respuesta la decide el servicio)',
      async (_name, call, serviceMethod) => {
        const request: { oldValue?: unknown } = {};
        service.findOne.mockRejectedValue(new Error('404 antes que 403'));
        service.findWithDeleted.mockRejectedValue(new Error('404 antes'));
        const forbidden = new Error('403');
        (service as unknown as Record<string, jest.Mock>)[
          serviceMethod
        ].mockRejectedValue(forbidden);

        await expect(call(request)).rejects.toBe(forbidden);

        expect(service.findOne).not.toHaveBeenCalled();
        expect(service.findWithDeleted).not.toHaveBeenCalled();
        expect(request.oldValue).toBeUndefined();
      },
    );

    it('un rol inexistente para el super-admin: la lectura previa falla en silencio y responde el servicio (404)', async () => {
      const notFound = new Error('404');
      service.findOne.mockRejectedValue(new Error('no existe'));
      service.remove.mockRejectedValue(notFound);
      const request: { oldValue?: unknown } = {};

      await expect(controller.remove('nope', ACTOR, request)).rejects.toBe(
        notFound,
      );
      expect(request.oldValue).toBeUndefined();
    });
  });
});
