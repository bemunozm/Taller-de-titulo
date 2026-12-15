import { NotFoundException } from '@nestjs/common';
import { CamerasController } from '../cameras/cameras.controller';
import { FamiliesController } from '../families/families.controller';
import { PermissionsController } from '../permissions/permissions.controller';
import { UsersController } from '../users/users.controller';
import { VehiclesController } from '../vehicles/vehicles.controller';
import { VisitsController } from '../visits/visits.controller';
import {
  AUDITABLE_KEY,
  type AuditableOptions,
} from './decorators/auditable.decorator';
import type { AuditCaptureRequest } from './audit-capture';
import type { TenantActor } from '../common/tenant/tenant-actor';

const ID = '11111111-1111-4111-8111-111111111111';
const ACTOR: TenantActor = {
  userId: 'actor-1',
  organizationId: 'org-1',
  isSuperAdmin: false,
  permissionNames: new Set(['condominium.view-all']),
};

function auditable(
  controller: { prototype: object },
  method: string,
): AuditableOptions {
  const handler = (controller.prototype as Record<string, unknown>)[method];
  return Reflect.getMetadata(
    AUDITABLE_KEY,
    handler as object,
  ) as AuditableOptions;
}

/**
 * Cada handler con `captureOldValue: true` deja la instantánea ANTERIOR en
 * `request.oldValue` antes de llamar al servicio que cambia la entidad (en
 * Unidades y Roles lo hace su propio controlador).
 */
describe('captureOldValue: el valor anterior llega a la auditoría', () => {
  it('Cámaras: PATCH y DELETE', async () => {
    const service = {
      findOne: jest.fn().mockResolvedValue({
        id: ID,
        name: 'Portón',
        encryptedSourceUrl: 'rtsp://u:p@h',
        active: true,
        roles: [{ id: 'r1', name: 'Conserje' }],
      }),
      update: jest.fn().mockResolvedValue({ id: ID }),
      remove: jest.fn().mockResolvedValue({ message: 'ok' }),
    };
    const controller = new CamerasController(
      service as never,
      { invalidate: jest.fn() } as never,
    );
    const updateRequest: AuditCaptureRequest = {};
    const removeRequest: AuditCaptureRequest = {};

    await controller.update(ID, { name: 'Nuevo' }, ACTOR, updateRequest);
    await controller.remove(ID, removeRequest);

    for (const request of [updateRequest, removeRequest]) {
      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón',
        active: true,
        roles: [{ id: 'r1', name: 'Conserje' }],
      });
    }
    expect(JSON.stringify(updateRequest)).not.toContain('rtsp://');
    expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      service.update.mock.invocationCallOrder[0],
    );
  });

  it('Familias: PATCH y DELETE (con el alcance del actor)', async () => {
    const service = {
      findOne: jest.fn().mockResolvedValue({
        id: ID,
        name: 'Familia Pérez',
        active: true,
        unit: { id: 'u1', identifier: 'A-101' },
        members: [{}, {}],
      }),
      update: jest.fn().mockResolvedValue({ id: ID, members: [] }),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new FamiliesController(
      service as never,
      {} as never,
      {} as never,
    );
    const updateRequest: AuditCaptureRequest = {};
    const removeRequest: AuditCaptureRequest = {};

    await controller.update(ID, { name: 'x' }, ACTOR, updateRequest);
    await controller.remove(ID, ACTOR, removeRequest);

    for (const request of [updateRequest, removeRequest]) {
      expect(request.oldValue).toMatchObject({
        id: ID,
        active: true,
        unit: { id: 'u1', identifier: 'A-101' },
        memberCount: 2,
      });
      expect(JSON.stringify(request)).not.toContain('Pérez');
    }
    // Actor que ve todo el condominio: sin acotar a una familia.
    expect(service.findOne).toHaveBeenCalledWith(ID, null);
  });

  it('Permisos: PATCH', async () => {
    const service = {
      findOne: jest.fn().mockResolvedValue({
        id: ID,
        name: 'users.read',
        description: 'Ver',
        module: 'users',
        action: 'read',
        roles: [{ name: 'x' }],
      }),
      update: jest.fn().mockResolvedValue({ id: ID }),
    };
    const controller = new PermissionsController(service as never);
    const request: AuditCaptureRequest = {};

    await controller.update(
      ID,
      { description: 'Nuevo' },
      { isSuperAdmin: true, organizationId: null },
      request,
    );

    expect(request.oldValue).toEqual({
      id: ID,
      name: 'users.read',
      description: 'Ver',
      module: 'users',
      action: 'read',
    });
  });

  it('Usuarios: PATCH deja valor anterior y nuevo (la respuesta es { affected }); DELETE el anterior', async () => {
    const before = {
      id: ID,
      name: 'Ana Pérez',
      email: 'ana@x.cl',
      emailVerified: true,
      roles: [{ id: 'r1', name: 'Residente' }],
    };
    const after = { ...before, roles: [{ id: 'r2', name: 'Administrador' }] };
    const service = {
      findOneInActorScope: jest
        .fn()
        .mockResolvedValueOnce(before)
        .mockResolvedValueOnce(after)
        .mockResolvedValueOnce(after),
      updateForActor: jest.fn().mockResolvedValue({ affected: 1 }),
      removeForActor: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const controller = new UsersController(
      service as never,
      {} as never,
      {} as never,
    );
    const updateRequest: AuditCaptureRequest = {};
    const removeRequest: AuditCaptureRequest = {};

    await expect(
      controller.update(ID, { roleIds: ['r2'] }, ACTOR, updateRequest),
    ).resolves.toEqual({ affected: 1 });
    await controller.remove(ID, ACTOR, removeRequest);

    expect(updateRequest.oldValue).toMatchObject({
      status: 'active',
      roles: [{ id: 'r1', name: 'Residente' }],
    });
    expect(updateRequest.auditNewValue).toMatchObject({
      roles: [{ id: 'r2', name: 'Administrador' }],
    });
    expect(removeRequest.oldValue).toMatchObject({ id: ID, status: 'active' });
    expect(JSON.stringify(updateRequest)).not.toContain('Pérez');
    // El estado previo y el nuevo se leen acotados al alcance del actor (otro condominio: 404, no se lee).
    expect(service.findOneInActorScope).toHaveBeenCalledTimes(3);
    for (const call of service.findOneInActorScope.mock.calls as unknown[][]) {
      expect(call.slice(0, 2)).toEqual([ID, ACTOR]);
    }
  });

  it('Vehículos: PUT y DELETE', async () => {
    const service = {
      findOneForActorOrFail: jest.fn().mockResolvedValue({
        id: ID,
        plate: 'ABCD12',
        color: 'Rojo',
        owner: { id: 'u1', name: 'Ana' },
      }),
      update: jest.fn().mockResolvedValue({ id: ID, plate: 'ABCD12' }),
      remove: jest.fn().mockResolvedValue({ message: 'ok' }),
    };
    const controller = new VehiclesController(service as never, {} as never);
    const updateRequest: AuditCaptureRequest = {};
    const removeRequest: AuditCaptureRequest = {};

    await controller.update(ID, { color: 'Azul' }, ACTOR, updateRequest);
    await controller.remove(ID, ACTOR, removeRequest);

    for (const request of [updateRequest, removeRequest]) {
      expect(request.oldValue).toEqual({
        id: ID,
        plate: 'ABCD12',
        color: 'Rojo',
        ownerId: 'u1',
      });
    }
  });

  it('Visitas: PATCH y DELETE', async () => {
    const service = {
      findOneForActor: jest.fn().mockResolvedValue({
        id: ID,
        visitorName: 'Juan Pérez',
        type: 'pedestrian',
        status: 'pending',
        host: { id: 'h1' },
      }),
      updateForActor: jest.fn().mockResolvedValue({ id: ID }),
      removeForActor: jest.fn().mockResolvedValue({ message: 'ok' }),
    };
    const controller = new VisitsController(service as never, {} as never);
    const updateRequest: AuditCaptureRequest = {};
    const removeRequest: AuditCaptureRequest = {};

    await controller.update(
      ID,
      { purpose: 'x' } as never,
      ACTOR,
      updateRequest,
    );
    await controller.remove(ID, ACTOR, removeRequest);

    for (const request of [updateRequest, removeRequest]) {
      expect(request.oldValue).toEqual({
        id: ID,
        type: 'pedestrian',
        status: 'pending',
        hostId: 'h1',
      });
      expect(JSON.stringify(request)).not.toContain('Juan');
    }
  });

  it('si el estado anterior no se puede leer, la operación sigue y responde su propio resultado', async () => {
    const service = {
      findOne: jest.fn().mockRejectedValue(new NotFoundException('no')),
      update: jest.fn().mockResolvedValue({ id: ID }),
    };
    const controller = new CamerasController(
      service as never,
      { invalidate: jest.fn() } as never,
    );
    const request: AuditCaptureRequest = {};

    await expect(controller.update(ID, {}, ACTOR, request)).resolves.toEqual({
      id: ID,
    });
    expect(request.oldValue).toBeUndefined();
  });

  it('los 12 sitios de este cambio declaran captureOldValue y snapshot de newValue donde la respuesta es la entidad', () => {
    for (const [controller, method] of [
      [CamerasController, 'update'],
      [CamerasController, 'remove'],
      [FamiliesController, 'update'],
      [FamiliesController, 'remove'],
      [PermissionsController, 'update'],
      [PermissionsController, 'remove'],
      [UsersController, 'update'],
      [UsersController, 'remove'],
      [VehiclesController, 'update'],
      [VehiclesController, 'remove'],
      [VisitsController, 'update'],
      [VisitsController, 'remove'],
    ] as const) {
      expect(auditable(controller, method).captureOldValue).toBe(true);
    }
    for (const [controller, method] of [
      [CamerasController, 'update'],
      [FamiliesController, 'update'],
      [PermissionsController, 'update'],
      [VehiclesController, 'update'],
      [VisitsController, 'update'],
    ] as const) {
      expect(auditable(controller, method).snapshot).toEqual(
        expect.any(Function),
      );
    }
  });
});
