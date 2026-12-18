import 'reflect-metadata';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod, StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import type { Response } from 'express';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { AuthGuard } from '../auth/auth.guard';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import type { ServiceKeyRequest } from '../auth/guards/service-api-key.guard';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import { VehicleCrossingsController } from './vehicle-crossings.controller';
import type { VehicleCrossingsService } from './vehicle-crossings.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const ID = 'cccccccc-0000-4000-8000-000000000001';

function actor(
  permissions: string[],
  familyId: string | null = null,
): TenantActor {
  return {
    userId: 'user-1',
    organizationId: ORG,
    isSuperAdmin: false,
    permissionNames: new Set(permissions),
    familyId,
  };
}

function setup() {
  const service = {
    ingest: jest.fn().mockResolvedValue({
      id: ID,
      readBy: 'none',
      counted: true,
      passageId: null,
    }),
    findPage: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    findImage: jest.fn().mockResolvedValue(null),
    exportItems: jest.fn().mockResolvedValue({ items: [] }),
  };
  const controller = new VehicleCrossingsController(
    service as unknown as VehicleCrossingsService,
    {
      getContext: () =>
        Promise.resolve({ organizationId: ORG, isSuperAdmin: false }),
    } as unknown as TenantContextService,
  );
  return { service, controller };
}

const proto = VehicleCrossingsController.prototype as unknown as Record<
  string,
  object
>;
const metadata = (handler: string, key: string): unknown =>
  Reflect.getMetadata(key, proto[handler]);

describe('VehicleCrossingsController', () => {
  describe('rutas, guards y permisos', () => {
    it('cuelga de /detections y la ingesta es POST vehicle-crossings con la API key de servicio', () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, VehicleCrossingsController),
      ).toBe('detections');
      expect(metadata('ingest', PATH_METADATA)).toBe('vehicle-crossings');
      expect(metadata('ingest', METHOD_METADATA)).toBe(RequestMethod.POST);
      expect(metadata('ingest', GUARDS_METADATA)).toEqual([ServiceApiKeyGuard]);
    });

    it.each(['list', 'exportCrossings', 'getSnapshot', 'getFrame'])(
      '%s exige sesión, AuthorizationGuard y detections.read',
      (handler) => {
        expect(metadata(handler, METHOD_METADATA)).toBe(RequestMethod.GET);
        expect(metadata(handler, GUARDS_METADATA)).toEqual([
          AuthGuard,
          AuthorizationGuard,
        ]);
        expect(metadata(handler, PERMISSIONS_KEY)).toEqual(['detections.read']);
      },
    );

    it('la exportación es GET vehicle-crossings/export, auditada como DATA_EXPORT', () => {
      expect(metadata('exportCrossings', PATH_METADATA)).toBe(
        'vehicle-crossings/export',
      );
      expect(metadata('exportCrossings', AUDITABLE_KEY)).toMatchObject({
        action: AuditAction.DATA_EXPORT,
        captureResponse: false,
      });
    });

    it('las rutas de lectura no colisionan con las de patentes', () => {
      expect(metadata('list', PATH_METADATA)).toBe('vehicle-crossings');
      expect(metadata('getSnapshot', PATH_METADATA)).toBe(
        'vehicle-crossings/:id/snapshot',
      );
      expect(metadata('getFrame', PATH_METADATA)).toBe(
        'vehicle-crossings/:id/frame',
      );
    });
  });

  describe('ingesta', () => {
    it('usa el condominio de la API key de servicio, nunca uno del body', async () => {
      const { controller, service } = setup();
      const dto = {
        cameraId: 'porton-hd',
        vehicleUid: 1,
        direction: 'entry',
        crossedAt: 2,
        firstSeenAt: 1,
      } as const;
      const req = {
        serviceKey: { organizationId: ORG },
      } as unknown as ServiceKeyRequest;
      await controller.ingest(req, { ...dto });
      expect(service.ingest).toHaveBeenCalledWith(dto, ORG);
    });

    it('sin condominio en la API key (guard no corrió): 403 y no se guarda nada', () => {
      const { controller, service } = setup();
      const dto = {
        cameraId: 'porton-hd',
        vehicleUid: 1,
        direction: 'entry',
        crossedAt: 2,
        firstSeenAt: 1,
      } as const;
      expect(() => controller.ingest({}, { ...dto })).toThrow(
        expect.objectContaining({ status: 403 }) as Error,
      );
      expect(service.ingest).not.toHaveBeenCalled();
    });
  });

  describe('lectura con alcance', () => {
    it('quien ve todo el condominio: sin alcance de familia (null)', async () => {
      const { controller, service } = setup();
      await controller.list(
        actor(['detections.read', 'condominium.view-all']),
        { readBy: 'none' },
      );
      expect(service.findPage).toHaveBeenCalledWith(
        { readBy: 'none' },
        { organizationId: ORG, isSuperAdmin: false },
        null,
      );
    });

    it('quien solo ve lo suyo: pasa su alcance de familia (el servicio devuelve la página vacía)', async () => {
      const { controller, service } = setup();
      await controller.list(actor(['detections.read'], 'fam-1'), {});
      expect(service.findPage).toHaveBeenCalledWith({}, expect.anything(), {
        userId: 'user-1',
        familyId: 'fam-1',
      });
    });

    it('exportación: pasa filtros y alcance al servicio y deja rastro de auditoría sin filas', async () => {
      const { controller, service } = setup();
      service.exportItems.mockResolvedValue({
        items: [{ id: 'x' }, { id: 'y' }],
      });
      const request: Record<string, unknown> = {};
      const result = await controller.exportCrossings(
        actor(['detections.read', 'condominium.view-all']),
        { readBy: 'none', counted: true },
        request,
      );
      expect(service.exportItems).toHaveBeenCalledWith(
        { readBy: 'none', counted: true },
        { organizationId: ORG, isSuperAdmin: false },
        null,
      );
      expect(result.items).toHaveLength(2);
      expect(request.auditNewValue).toMatchObject({
        rowCount: 2,
        filters: { readBy: 'none', counted: true },
      });
      expect(JSON.stringify(request.auditNewValue)).not.toContain('"id"');
    });

    it('exportación con alcance de familia: pasa el alcance (el servicio devuelve vacío)', async () => {
      const { controller, service } = setup();
      await controller.exportCrossings(
        actor(['detections.read'], 'fam-1'),
        {},
        {},
      );
      expect(service.exportItems).toHaveBeenCalledWith({}, expect.anything(), {
        userId: 'user-1',
        familyId: 'fam-1',
      });
    });

    it('imagen inexistente o fuera de alcance: 404 con el mismo mensaje para todos los casos', async () => {
      const { controller } = setup();
      const res = { once: jest.fn(), set: jest.fn() } as unknown as Response;
      await expect(
        controller.getSnapshot(
          ID,
          actor(['detections.read', 'condominium.view-all']),
          res,
        ),
      ).rejects.toMatchObject({ status: 404, message: 'Imagen no encontrada' });
    });

    it('imagen visible: stream JPEG sin caché', async () => {
      const { controller, service } = setup();
      service.findImage.mockResolvedValue({
        stream: Readable.from([Buffer.from([0xff, 0xd8, 0xff])]),
        contentType: 'image/jpeg',
        contentLength: 3,
      });
      const headers: Record<string, string> = {};
      const res = {
        once: jest.fn(),
        set: (k: string | Record<string, string>, v?: string) => {
          if (typeof k === 'string') headers[k] = v ?? '';
          else Object.assign(headers, k);
        },
      } as unknown as Response;
      const out = await controller.getFrame(
        ID,
        actor(['detections.read', 'condominium.view-all']),
        res,
      );
      expect(out).toBeInstanceOf(StreamableFile);
      expect(JSON.stringify(headers).toLowerCase()).toContain('no-store');
    });
  });
});
