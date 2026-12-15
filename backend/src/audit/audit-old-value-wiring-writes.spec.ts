import { CamerasController } from '../cameras/cameras.controller';
import { FamiliesController } from '../families/families.controller';
import { HubController } from '../hub/hub.controller';
import { UsersController } from '../users/users.controller';
import { VisitsController } from '../visits/visits.controller';
import {
  AUDITABLE_KEY,
  type AuditableOptions,
} from './decorators/auditable.decorator';
import type { AuditCaptureRequest } from './audit-capture';
import type { TenantActor } from '../common/tenant/tenant-actor';

const ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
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
 * Misma forma en `oldValue` (lo que deja el handler en `request.oldValue`) y
 * `newValue` (la respuesta pasada por el `snapshot` del decorador).
 */
function newValueOf(
  controller: { prototype: object },
  method: string,
  response: unknown,
): Record<string, unknown> | null {
  const snapshot = auditable(controller, method).snapshot;
  expect(snapshot).toEqual(expect.any(Function));
  return snapshot ? snapshot(response) : null;
}

describe('captureOldValue en las escrituras auditadas que faltaban', () => {
  describe('Cámaras: encender/apagar y configuración', () => {
    const camera = {
      id: ID,
      name: 'Portón 1',
      encryptedSourceUrl: 'rtsp://u:p@h/x',
      enableLpr: false,
      enableGuardian: false,
      guardianZones: [{ type: 'intrusion', points: [{ x: 0, y: 0 }] }],
      guardianPassageLine: null,
      guardianFaceMode: 'off',
      lprSettings: null,
    };

    function build() {
      const service = {
        findOne: jest.fn().mockResolvedValue(camera),
        updateLprStatus: jest
          .fn()
          .mockResolvedValue({ id: ID, name: 'Portón 1', enableLpr: true }),
        updateGuardianStatus: jest.fn().mockResolvedValue({
          id: ID,
          name: 'Portón 1',
          enableGuardian: true,
        }),
        updateGuardianZones: jest.fn().mockResolvedValue({
          id: ID,
          name: 'Portón 1',
          guardianZones: [
            { type: 'loitering', points: [{ x: 1, y: 1 }] },
            { type: 'intrusion', points: [{ x: 0, y: 0 }] },
          ],
        }),
        updateGuardianPassageLine: jest.fn().mockResolvedValue({
          id: ID,
          name: 'Portón 1',
          guardianPassageLine: {
            from: { x: 0.1, y: 0.1 },
            to: { x: 0.9, y: 0.1 },
            exitSide: 'right',
          },
        }),
        updateGuardianFace: jest.fn().mockResolvedValue({
          id: ID,
          name: 'Portón 1',
          guardianFaceMode: 'bestshot',
        }),
        updateLprSettings: jest.fn().mockResolvedValue({
          id: ID,
          name: 'Portón 1',
          enableLpr: false,
          lprSettings: { action: 'access', zone: [[{ x: 0, y: 0 }]] },
        }),
      };
      const controller = new CamerasController(
        service as never,
        { invalidate: jest.fn() } as never,
      );
      return { service, controller };
    }

    it('enable-lpr: Apagada -> Encendida, mismo conjunto de claves', async () => {
      const { service, controller } = build();
      const request: AuditCaptureRequest = {};
      const response = await controller.enableLpr(ID, true, request);

      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón 1',
        enableLpr: false,
      });
      expect(newValueOf(CamerasController, 'enableLpr', response)).toEqual({
        id: ID,
        name: 'Portón 1',
        enableLpr: true,
      });
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.updateLprStatus.mock.invocationCallOrder[0],
      );
    });

    it('enable-guardian', async () => {
      const { service, controller } = build();
      const request: AuditCaptureRequest = {};
      const response = await controller.enableGuardian(ID, true, request);

      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón 1',
        enableGuardian: false,
      });
      expect(newValueOf(CamerasController, 'enableGuardian', response)).toEqual(
        { id: ID, name: 'Portón 1', enableGuardian: true },
      );
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.updateGuardianStatus.mock.invocationCallOrder[0],
      );
    });

    it('zones: cantidad y tipos antes y después, sin puntos', async () => {
      const { service, controller } = build();
      const request: AuditCaptureRequest = {};
      const response = await controller.updateZones(ID, { zones: [] }, request);

      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón 1',
        zoneCount: 1,
        zoneTypes: ['intrusion'],
      });
      expect(newValueOf(CamerasController, 'updateZones', response)).toEqual({
        id: ID,
        name: 'Portón 1',
        zoneCount: 2,
        zoneTypes: ['intrusion', 'loitering'],
      });
      expect(JSON.stringify(request)).not.toContain('"x"');
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.updateGuardianZones.mock.invocationCallOrder[0],
      );
    });

    it('guardian-passage-line: sin línea -> con línea', async () => {
      const { service, controller } = build();
      const request: AuditCaptureRequest = {};
      const response = await controller.updateGuardianPassageLine(
        ID,
        { passageLine: null },
        request,
      );

      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón 1',
        hasPassageLine: false,
        passageLineExitSide: null,
      });
      expect(
        newValueOf(CamerasController, 'updateGuardianPassageLine', response),
      ).toEqual({
        id: ID,
        name: 'Portón 1',
        hasPassageLine: true,
        passageLineExitSide: 'right',
      });
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.updateGuardianPassageLine.mock.invocationCallOrder[0],
      );
    });

    it('guardian-face: nivel anterior -> nuevo (solo el nivel)', async () => {
      const { service, controller } = build();
      const request: AuditCaptureRequest = {};
      const response = await controller.updateGuardianFace(
        ID,
        { faceMode: 'bestshot' },
        request,
        ACTOR,
      );

      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón 1',
        guardianFaceMode: 'off',
      });
      expect(
        newValueOf(CamerasController, 'updateGuardianFace', response),
      ).toEqual({ id: ID, name: 'Portón 1', guardianFaceMode: 'bestshot' });
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.updateGuardianFace.mock.invocationCallOrder[0],
      );
    });

    it('lpr-settings: defaults (null) -> ajustes resumidos', async () => {
      const { service, controller } = build();
      const request: AuditCaptureRequest = {};
      const response = await controller.updateLprSettings(
        ID,
        { action: 'access' } as never,
        request,
      );

      expect(request.oldValue).toEqual({
        id: ID,
        name: 'Portón 1',
        enableLpr: false,
        lprSettings: null,
      });
      expect(
        newValueOf(CamerasController, 'updateLprSettings', response),
      ).toEqual({
        id: ID,
        name: 'Portón 1',
        enableLpr: false,
        lprSettings: {
          action: 'access',
          zoneCount: 1,
          hasDirectionLine: false,
          directionLineExitSide: null,
        },
      });
      expect(JSON.stringify(request)).not.toContain('rtsp://');
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.updateLprSettings.mock.invocationCallOrder[0],
      );
    });

    it('si la cámara no se puede leer, la operación sigue y responde lo suyo', async () => {
      const { service, controller } = build();
      service.findOne.mockRejectedValue(new Error('404'));
      const request: AuditCaptureRequest = {};

      await expect(controller.enableLpr(ID, true, request)).resolves.toEqual({
        id: ID,
        name: 'Portón 1',
        enableLpr: true,
      });
      expect(request.oldValue).toBeUndefined();
    });

    it('los 5 handlers declaran captureOldValue + snapshot', () => {
      for (const method of [
        'enableLpr',
        'enableGuardian',
        'updateZones',
        'updateGuardianPassageLine',
        'updateLprSettings',
      ]) {
        const options = auditable(CamerasController, method);
        expect(options.captureOldValue).toBe(true);
        expect(options.captureResponse).toBe(true);
        expect(options.snapshot).toEqual(expect.any(Function));
      }
    });
  });

  describe('Familias: restaurar y miembros', () => {
    const before = {
      id: ID,
      name: 'Familia Pérez',
      active: true,
      unit: { id: 'u1', identifier: 'A-101' },
      members: [{ id: 'm1' }],
    };
    const after = { ...before, members: [{ id: 'm1' }, { id: 'm2' }] };

    function build() {
      const service = {
        findOne: jest.fn().mockResolvedValue(before),
        addMember: jest.fn().mockResolvedValue(after),
        addMembers: jest.fn().mockResolvedValue(after),
        removeMember: jest.fn().mockResolvedValue(before),
        restore: jest.fn().mockResolvedValue({ ...before, deletedAt: null }),
      };
      return {
        service,
        controller: new FamiliesController(
          service as never,
          {} as never,
          {} as never,
        ),
      };
    }

    it('agregar miembro, agregar varios y quitar: memberCount antes y después', async () => {
      const { service, controller } = build();
      const added: AuditCaptureRequest = {};
      const bulk: AuditCaptureRequest = {};
      const removed: AuditCaptureRequest = {};

      const addResponse = await controller.addMember(
        ID,
        { userId: USER_ID },
        ACTOR,
        added,
      );
      await controller.addMembers(ID, { userIds: [USER_ID] }, ACTOR, bulk);
      await controller.removeMember(ID, USER_ID, ACTOR, removed);

      for (const request of [added, bulk, removed]) {
        expect(request.oldValue).toMatchObject({
          id: ID,
          active: true,
          unit: { id: 'u1', identifier: 'A-101' },
          memberCount: 1,
        });
        expect(JSON.stringify(request)).not.toContain('Pérez');
      }
      expect(
        newValueOf(FamiliesController, 'addMember', addResponse),
      ).toMatchObject({
        memberCount: 2,
        unit: { id: 'u1', identifier: 'A-101' },
      });
      expect(service.findOne).toHaveBeenCalledWith(ID, null);
      expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        service.addMember.mock.invocationCallOrder[0],
      );
    });

    it('restaurar: el estado anterior es "eliminada" (no se lee); newValue acotado', async () => {
      const { controller } = build();
      const response = await controller.restore(ID, ACTOR);

      expect(auditable(FamiliesController, 'restore').captureOldValue).toBe(
        undefined,
      );
      expect(newValueOf(FamiliesController, 'restore', response)).toMatchObject(
        { id: ID, deletedAt: null, memberCount: 1 },
      );
    });

    it('los 3 handlers de miembros declaran captureOldValue + snapshot', () => {
      for (const method of ['addMember', 'addMembers', 'removeMember']) {
        const options = auditable(FamiliesController, method);
        expect(options.captureOldValue).toBe(true);
        expect(options.snapshot).toEqual(expect.any(Function));
      }
    });
  });

  describe('Usuarios: deshabilitar y habilitar', () => {
    const active = {
      id: USER_ID,
      name: 'Ana Pérez',
      email: 'ana@x.cl',
      emailVerified: true,
      deletedAt: null,
      roles: [{ id: 'r1', name: 'Residente' }],
    };
    const disabled = { ...active, deletedAt: new Date('2026-12-01T10:00:00Z') };

    function build(sequence: unknown[]) {
      const findOneInActorScope = jest.fn();
      for (const user of sequence) {
        findOneInActorScope.mockResolvedValueOnce(user);
      }
      const service = {
        findOneInActorScope,
        disableForActor: jest.fn().mockResolvedValue({ affected: 1 }),
        enableForActor: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      const controller = new UsersController(
        service as never,
        {} as never,
        {} as never,
      );
      return { service, controller };
    }

    it('deshabilitar: active -> disabled (la cuenta se lee acotada al actor, incluida la deshabilitada)', async () => {
      const { service, controller } = build([active, disabled]);
      const request: AuditCaptureRequest = {};

      await expect(
        controller.disable(USER_ID, ACTOR, request),
      ).resolves.toEqual({
        affected: 1,
      });

      expect(request.oldValue).toMatchObject({ id: USER_ID, status: 'active' });
      expect(request.auditNewValue).toMatchObject({
        id: USER_ID,
        status: 'disabled',
        deletedAt: '2026-12-01T10:00:00.000Z',
      });
      expect(Object.keys(request.oldValue as object).sort()).toEqual(
        Object.keys(request.auditNewValue as object).sort(),
      );
      expect(JSON.stringify(request)).not.toContain('Pérez');
      expect(service.findOneInActorScope).toHaveBeenCalledWith(USER_ID, ACTOR, {
        includeDisabled: true,
      });
      expect(
        service.findOneInActorScope.mock.invocationCallOrder[0],
      ).toBeLessThan(service.disableForActor.mock.invocationCallOrder[0]);
    });

    it('habilitar: disabled -> active', async () => {
      const { controller } = build([disabled, active]);
      const request: AuditCaptureRequest = {};

      await controller.enable(USER_ID, ACTOR, request);

      expect(request.oldValue).toMatchObject({ status: 'disabled' });
      expect(request.auditNewValue).toMatchObject({ status: 'active' });
    });

    it('si la lectura falla, la operación igual se ejecuta', async () => {
      const { service, controller } = build([]);
      service.findOneInActorScope.mockRejectedValue(new Error('db'));
      const request: AuditCaptureRequest = {};

      await expect(
        controller.disable(USER_ID, ACTOR, request),
      ).resolves.toEqual({
        affected: 1,
      });
      expect(request.oldValue).toBeUndefined();
      expect(request.auditNewValue).toBeUndefined();
    });

    it('declaran captureOldValue', () => {
      expect(auditable(UsersController, 'disable').captureOldValue).toBe(true);
      expect(auditable(UsersController, 'enable').captureOldValue).toBe(true);
    });
  });

  describe('Visitas: check-in, check-out y cancelar', () => {
    const scheduled = {
      id: ID,
      visitorName: 'Juan Pérez',
      type: 'pedestrian',
      status: 'scheduled',
      usedCount: 0,
      entryTime: null,
      host: { id: 'h1' },
    };

    it('cada acción guarda el estado anterior antes de llamar al servicio y el newValue tiene la misma forma', async () => {
      const service = {
        findOneForActor: jest.fn().mockResolvedValue(scheduled),
        checkInForActor: jest.fn().mockResolvedValue({
          ...scheduled,
          status: 'in_progress',
          usedCount: 1,
        }),
        checkOutForActor: jest
          .fn()
          .mockResolvedValue({ ...scheduled, status: 'completed' }),
        cancelForActor: jest
          .fn()
          .mockResolvedValue({ ...scheduled, status: 'cancelled' }),
      };
      const controller = new VisitsController(service as never, {} as never);
      const checkIn: AuditCaptureRequest = {};
      const checkOut: AuditCaptureRequest = {};
      const cancel: AuditCaptureRequest = {};

      const inResponse = await controller.checkIn(ID, ACTOR, checkIn);
      const outResponse = await controller.checkOut(ID, ACTOR, checkOut);
      const cancelResponse = await controller.cancel(ID, ACTOR, cancel);

      for (const request of [checkIn, checkOut, cancel]) {
        expect(request.oldValue).toEqual({
          id: ID,
          type: 'pedestrian',
          status: 'scheduled',
          usedCount: 0,
          entryTime: null,
          hostId: 'h1',
        });
        expect(JSON.stringify(request)).not.toContain('Juan');
      }
      expect(newValueOf(VisitsController, 'checkIn', inResponse)).toMatchObject(
        {
          status: 'in_progress',
          usedCount: 1,
          hostId: 'h1',
        },
      );
      expect(
        newValueOf(VisitsController, 'checkOut', outResponse),
      ).toMatchObject({ status: 'completed' });
      expect(
        newValueOf(VisitsController, 'cancel', cancelResponse),
      ).toMatchObject({ status: 'cancelled' });
      expect(service.findOneForActor.mock.invocationCallOrder[0]).toBeLessThan(
        service.checkInForActor.mock.invocationCallOrder[0],
      );
      expect(service.findOneForActor).toHaveBeenCalledWith(ID, ACTOR);
      for (const method of ['checkIn', 'checkOut', 'cancel']) {
        expect(auditable(VisitsController, method).captureOldValue).toBe(true);
      }
    });
  });

  describe('Hub: PATCH /hubs/:hubId', () => {
    it('oldValue = { hubId, changes } con el valor anterior de SOLO los campos enviados', async () => {
      const service = {
        findByHubId: jest.fn().mockResolvedValue({
          hubId: 'hub-001',
          location: 'Portón',
          active: true,
          type: 'physical_hub',
          accessType: 'vehicular',
        }),
        update: jest
          .fn()
          .mockResolvedValue({ hubId: 'hub-001', active: false }),
      };
      const controller = new HubController(service as never);
      const req: AuditCaptureRequest & { auditNewValue?: unknown } = {};

      await controller.update(
        'hub-001',
        { active: false, location: undefined },
        req,
      );

      expect(req.oldValue).toEqual({
        hubId: 'hub-001',
        changes: { active: true },
      });
      expect(req.auditNewValue).toEqual({
        hubId: 'hub-001',
        changes: { active: false, location: undefined },
      });
      expect(service.findByHubId.mock.invocationCallOrder[0]).toBeLessThan(
        service.update.mock.invocationCallOrder[0],
      );
      expect(auditable(HubController, 'update').captureOldValue).toBe(true);
    });
  });
});
