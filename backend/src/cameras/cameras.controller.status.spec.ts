import 'reflect-metadata';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { CamerasController } from './cameras.controller';
import type { CamerasService } from './cameras.service';
import type { CameraStatusService } from './camera-status.service';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import type { AuditService } from '../audit/audit.service';
import type { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { handlerMetadata } from '../test-utils/handler-metadata';
import type { TenantActor } from '../common/tenant/tenant-actor';

const CAMERA_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ORG = '11111111-1111-4111-8111-111111111111';
const ACTOR: TenantActor = {
  userId: 'user-1',
  organizationId: ORG,
  isSuperAdmin: false,
  permissionNames: new Set(['cameras.update']),
};

describe('CamerasController: GET /cameras/status', () => {
  it('exige cameras.update', () => {
    expect(
      handlerMetadata(CamerasController, 'getStatus', PERMISSIONS_KEY),
    ).toEqual(['cameras.update']);
  });

  it('está declarada ANTES de GET :id (si no, "status" se leería como un id)', () => {
    const methods = Object.getOwnPropertyNames(CamerasController.prototype);

    expect(handlerMetadata(CamerasController, 'getStatus', PATH_METADATA)).toBe(
      'status',
    );
    expect(methods.indexOf('getStatus')).toBeLessThan(
      methods.indexOf('findOne'),
    );
  });

  it('delega con el condominio del actor', async () => {
    const getStatus = jest.fn().mockResolvedValue({ system: {}, cameras: [] });
    const controller = new CamerasController(
      {} as CamerasService,
      { getStatus } as unknown as CameraStatusService,
    );
    const tenant = { organizationId: ORG, isSuperAdmin: false };

    await controller.getStatus(tenant);

    expect(getStatus).toHaveBeenCalledWith(tenant);
  });
});

describe('CamerasController: permiso de análisis y caché de estado', () => {
  let camerasService: {
    create: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
    registerInMediamtxWithReason: jest.Mock;
    updateLprStatus: jest.Mock;
    updateGuardianStatus: jest.Mock;
  };
  let invalidate: jest.Mock;
  let controller: CamerasController;

  beforeEach(() => {
    camerasService = {
      create: jest.fn().mockResolvedValue({ id: CAMERA_ID }),
      findOne: jest.fn().mockResolvedValue({ id: CAMERA_ID, name: 'Portón' }),
      update: jest.fn().mockResolvedValue({ id: CAMERA_ID }),
      remove: jest.fn().mockResolvedValue({ message: 'ok' }),
      registerInMediamtxWithReason: jest.fn(),
      updateLprStatus: jest.fn().mockResolvedValue({}),
      updateGuardianStatus: jest.fn().mockResolvedValue({}),
    };
    invalidate = jest.fn();
    controller = new CamerasController(
      camerasService as unknown as CamerasService,
      { invalidate } as unknown as CameraStatusService,
    );
  });

  it('create y update pasan al actor (el servicio decide con sus permisos)', async () => {
    const dto = { name: 'Portón', sourceUrl: 'rtsp://x', roleIds: [] };

    await controller.create(dto, ACTOR);
    await controller.update(CAMERA_ID, { enableLpr: true }, ACTOR, {});

    expect(camerasService.create).toHaveBeenCalledWith(dto, ACTOR);
    expect(camerasService.update).toHaveBeenCalledWith(
      CAMERA_ID,
      { enableLpr: true },
      ACTOR,
    );
  });

  it('las mutaciones invalidan el caché de estado; si fallan, no', async () => {
    await controller.create(
      { name: 'a', sourceUrl: 'rtsp://x', roleIds: [] },
      ACTOR,
    );
    await controller.update(CAMERA_ID, {}, ACTOR, {});
    await controller.remove(CAMERA_ID, {});
    await controller.enableLpr(CAMERA_ID, true, {});
    await controller.enableGuardian(CAMERA_ID, true, {});
    camerasService.registerInMediamtxWithReason.mockResolvedValue({
      registered: true,
    });
    await controller.register(CAMERA_ID);
    expect(invalidate).toHaveBeenCalledTimes(6);

    invalidate.mockClear();
    camerasService.update.mockRejectedValue(new Error('403'));
    await expect(controller.update(CAMERA_ID, {}, ACTOR, {})).rejects.toThrow();
    expect(invalidate).not.toHaveBeenCalled();
  });

  describe('POST :id/register', () => {
    it('éxito: { registered: true }', async () => {
      camerasService.registerInMediamtxWithReason.mockResolvedValue({
        registered: true,
      });

      await expect(controller.register(CAMERA_ID)).resolves.toEqual({
        registered: true,
      });
    });

    it('fallo: 200 con { registered: false } y el motivo que dio el servicio', async () => {
      camerasService.registerInMediamtxWithReason.mockResolvedValue({
        registered: false,
        reason: 'motivo',
      });

      await expect(controller.register(CAMERA_ID)).resolves.toEqual({
        registered: false,
        reason: 'motivo',
      });
    });
  });
});

describe('GET /cameras/:id/source: auditoría de la credencial', () => {
  const SECRET_URL = 'rtsp://admin:Sup3rSecreta@10.0.0.5:554/stream';

  it('se audita como READ del módulo de cámaras y NO captura la respuesta', () => {
    const config = handlerMetadata(
      CamerasController,
      'getSource',
      AUDITABLE_KEY,
    ) as Record<string, unknown>;

    expect(config).toMatchObject({
      module: AuditModule.CAMERAS,
      action: AuditAction.READ,
      entityType: 'Camera',
    });
    expect(config.captureResponse).toBeFalsy();
    expect(config.captureRequest).toBeFalsy();
  });

  it('con el interceptor real: queda el registro y la URL con credenciales NO llega a audit_logs', async () => {
    const log = jest.fn().mockResolvedValue(undefined);
    const interceptor = new AuditInterceptor(
      new Reflector(),
      { log } as unknown as AuditService,
      {
        getOrganizationIdForUser: jest.fn().mockResolvedValue(ORG),
      } as unknown as OrganizationMembershipService,
    );
    const handler = Object.getOwnPropertyDescriptor(
      CamerasController.prototype,
      'getSource',
    )?.value as () => unknown;
    const context = {
      getHandler: () => handler,
      switchToHttp: () => ({
        getRequest: () => ({
          user: { id: 'user-1' },
          params: { id: CAMERA_ID },
          headers: {},
          url: `/api/v1/cameras/${CAMERA_ID}/source`,
          method: 'GET',
          tenantContext: { organizationId: ORG, isSuperAdmin: false },
        }),
        getResponse: () => ({ statusCode: 200 }),
      }),
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => of({ sourceUrl: SECRET_URL }) };

    await lastValueFrom(interceptor.intercept(context, next));
    for (let i = 0; i < 5 && log.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(log).toHaveBeenCalledTimes(1);
    const [[entry]] = log.mock.calls as Array<[Record<string, unknown>]>;
    expect(entry).toMatchObject({
      module: AuditModule.CAMERAS,
      action: AuditAction.READ,
      userId: 'user-1',
      entityId: CAMERA_ID,
      organizationId: ORG,
    });
    expect(entry.newValue).toBeUndefined();
    expect(JSON.stringify(entry)).not.toMatch(/Sup3rSecreta|rtsp:/);
  });
});
