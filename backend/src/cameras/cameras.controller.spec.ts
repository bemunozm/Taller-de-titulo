import { Test, TestingModule } from '@nestjs/testing';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { CamerasController } from './cameras.controller';
import { CamerasService } from './cameras.service';
import { CameraStatusService } from './camera-status.service';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { GUARDS_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';

import { classMetadata, handlerMetadata } from '../test-utils/handler-metadata';
import { UpdateGuardianZonesDto } from './dto/update-guardian-zones.dto';
import { UpdateLprSettingsDto } from './dto/lpr-settings.dto';
import { UpdateGuardianPassageLineDto } from './dto/update-guardian-passage-line.dto';
import { UpdateGuardianFaceDto } from './dto/update-guardian-face.dto';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';

const CAMERA_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const noStatus = { invalidate: jest.fn() } as unknown as CameraStatusService;

describe('CamerasController', () => {
  let controller: CamerasController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CamerasController],
      providers: [
        { provide: CamerasService, useValue: {} },
        { provide: CameraStatusService, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthorizationGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<CamerasController>(CamerasController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  /**
   * Fase 4 · P5.B: la URL de origen es una credencial (RTSP con usuario y
   * contraseña): exige `cameras.update`, no `cameras.read` (que tiene, por
   * ejemplo, el rol Seguridad).
   */
  it('GET /cameras/:id/source exige cameras.update', () => {
    expect(
      handlerMetadata(CamerasController, 'getSource', PERMISSIONS_KEY),
    ).toEqual(['cameras.update']);
  });

  it('GET /cameras/:id/has-source es de administración: exige cameras.update', () => {
    expect(
      handlerMetadata(CamerasController, 'hasSource', PERMISSIONS_KEY),
    ).toEqual(['cameras.update']);
  });

  it('GET /cameras y /cameras/:id siguen con cameras.read (el servicio reduce la vista)', () => {
    expect(
      handlerMetadata(CamerasController, 'findAll', PERMISSIONS_KEY),
    ).toEqual(['cameras.read']);
    expect(
      handlerMetadata(CamerasController, 'findOne', PERMISSIONS_KEY),
    ).toEqual(['cameras.read']);
  });

  it.each(['findOne', 'update', 'remove'] as const)(
    'P5.C: %s valida el id con ParseUUIDPipe (un id no UUID -> 400, antes 500)',
    (method) => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        CamerasController,
        method,
      ) as Record<string, { data?: string; pipes?: unknown[] }>;
      const idArg = Object.values(args).find((arg) => arg.data === 'id');
      expect(idArg?.pipes).toEqual([ParseUuidLowercasePipe]);
    },
  );

  /**
   * Fase 4 · P9 (QA MEDIO): `PATCH /cameras/:id/zones` valida el body con
   * `UpdateGuardianZonesDto` (antes `zones: any[]`) y el id con ParseUUIDPipe.
   */
  describe('PATCH /cameras/:id/zones', () => {
    function routeArgs(): Array<{
      index: number;
      data?: string;
      pipes?: unknown[];
    }> {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        CamerasController,
        'updateZones',
      ) as Record<string, { index: number; data?: string; pipes?: unknown[] }>;
      return Object.values(args);
    }

    it('valida el id con ParseUUIDPipe', () => {
      const idArg = routeArgs().find((arg) => arg.data === 'id');
      expect(idArg?.pipes).toEqual([ParseUuidLowercasePipe]);
    });

    it('recibe el body completo tipado con UpdateGuardianZonesDto (lo valida la ValidationPipe global)', () => {
      const bodyArg = routeArgs().find(
        (arg) => arg.data === undefined && arg.index === 1,
      );
      expect(bodyArg).toBeDefined();
      const paramTypes = Reflect.getMetadata(
        'design:paramtypes',
        CamerasController.prototype,
        'updateZones',
      ) as unknown[];
      expect(paramTypes[1]).toBe(UpdateGuardianZonesDto);
    });

    it('exige cameras.update', () => {
      expect(
        handlerMetadata(CamerasController, 'updateZones', PERMISSIONS_KEY),
      ).toEqual(['cameras.update']);
    });

    it('pasa las zonas validadas al servicio', async () => {
      const updateGuardianZones = jest
        .fn()
        .mockResolvedValue({ id: 'c', name: 'n', guardianZones: [] });
      const zonesController = new CamerasController(
        {
          updateGuardianZones,
        } as unknown as CamerasService,
        noStatus,
      );
      const dto = Object.assign(new UpdateGuardianZonesDto(), {
        zones: [
          [
            { x: 0.1, y: 0.1 },
            { x: 0.9, y: 0.1 },
            { x: 0.5, y: 0.9 },
          ],
        ],
      });

      await zonesController.updateZones(CAMERA_ID, dto, {});

      expect(updateGuardianZones).toHaveBeenCalledWith(CAMERA_ID, dto.zones);
    });
  });

  describe('PATCH /cameras/:id/guardian-face (módulo de rostro)', () => {
    const ACTOR = {
      permissionNames: new Set(['cameras.enable-ia']),
    } as unknown as TenantActor;

    it('exige cameras.enable-ia, valida el id (UUID) y el body (UpdateGuardianFaceDto)', () => {
      expect(
        handlerMetadata(
          CamerasController,
          'updateGuardianFace',
          PERMISSIONS_KEY,
        ),
      ).toEqual(['cameras.enable-ia']);
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        CamerasController,
        'updateGuardianFace',
      ) as Record<string, { index: number; data?: string; pipes?: unknown[] }>;
      const idArg = Object.values(args).find((arg) => arg.data === 'id');
      expect(idArg?.pipes).toEqual([ParseUuidLowercasePipe]);
      const paramTypes = Reflect.getMetadata(
        'design:paramtypes',
        CamerasController.prototype,
        'updateGuardianFace',
      ) as unknown[];
      expect(paramTypes[1]).toBe(UpdateGuardianFaceDto);
    });

    it('está auditado (módulo cámaras, UPDATE) con instantánea acotada', () => {
      expect(
        handlerMetadata(CamerasController, 'updateGuardianFace', AUDITABLE_KEY),
      ).toEqual(
        expect.objectContaining({
          module: AuditModule.CAMERAS,
          action: AuditAction.UPDATE,
          entityType: 'Camera',
          captureOldValue: true,
          captureResponse: true,
          snapshot: expect.any(Function) as unknown,
        }),
      );
    });

    it('delega en el servicio (acotado al tenant) con el nivel', async () => {
      const updateGuardianFace = jest.fn().mockResolvedValue({ id: CAMERA_ID });
      const faceController = new CamerasController(
        {
          updateGuardianFace,
          findOne: jest.fn().mockResolvedValue({}),
        } as unknown as CamerasService,
        noStatus,
      );

      await faceController.updateGuardianFace(
        CAMERA_ID,
        { faceMode: 'bestshot' },
        {},
        ACTOR,
      );

      expect(updateGuardianFace).toHaveBeenCalledWith(
        CAMERA_ID,
        'bestshot',
        ACTOR,
      );
    });
  });

  describe('PATCH /cameras/:id/guardian-passage-line (bitácora peatonal)', () => {
    it('exige cameras.update, valida el id (UUID) y el body (UpdateGuardianPassageLineDto)', () => {
      expect(
        handlerMetadata(
          CamerasController,
          'updateGuardianPassageLine',
          PERMISSIONS_KEY,
        ),
      ).toEqual(['cameras.update']);
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        CamerasController,
        'updateGuardianPassageLine',
      ) as Record<string, { index: number; data?: string; pipes?: unknown[] }>;
      const idArg = Object.values(args).find((arg) => arg.data === 'id');
      expect(idArg?.pipes).toEqual([ParseUuidLowercasePipe]);
      const paramTypes = Reflect.getMetadata(
        'design:paramtypes',
        CamerasController.prototype,
        'updateGuardianPassageLine',
      ) as unknown[];
      expect(paramTypes[1]).toBe(UpdateGuardianPassageLineDto);
    });

    it('está auditado (módulo cámaras, UPDATE) igual que las zonas', () => {
      expect(
        handlerMetadata(
          CamerasController,
          'updateGuardianPassageLine',
          AUDITABLE_KEY,
        ),
      ).toEqual(
        expect.objectContaining({
          module: AuditModule.CAMERAS,
          action: AuditAction.UPDATE,
          entityType: 'Camera',
          captureResponse: true,
        }),
      );
      expect(
        handlerMetadata(CamerasController, 'updateZones', AUDITABLE_KEY),
      ).toEqual(
        expect.objectContaining({
          module: AuditModule.CAMERAS,
          action: AuditAction.UPDATE,
        }),
      );
    });

    it('delega en el servicio (acotado al tenant) con la línea o null', async () => {
      const updateGuardianPassageLine = jest
        .fn()
        .mockResolvedValue({ id: CAMERA_ID });
      const passageController = new CamerasController(
        {
          updateGuardianPassageLine,
        } as unknown as CamerasService,
        noStatus,
      );
      const line = {
        from: { x: 0.3, y: 0.6 },
        to: { x: 0.7, y: 0.6 },
        exitSide: 'left',
      } as const;

      await passageController.updateGuardianPassageLine(
        CAMERA_ID,
        Object.assign(new UpdateGuardianPassageLineDto(), {
          passageLine: line,
        }),
        {},
      );
      await passageController.updateGuardianPassageLine(
        CAMERA_ID,
        Object.assign(new UpdateGuardianPassageLineDto(), {
          passageLine: null,
        }),
        {},
      );

      expect(updateGuardianPassageLine).toHaveBeenNthCalledWith(
        1,
        CAMERA_ID,
        line,
      );
      expect(updateGuardianPassageLine).toHaveBeenNthCalledWith(
        2,
        CAMERA_ID,
        null,
      );
    });
  });

  describe('/cameras/:id/lpr-settings (plan LPR por cámara, F2)', () => {
    it('PATCH exige cameras.enable-ia y valida id (UUID) y body (UpdateLprSettingsDto)', () => {
      expect(
        handlerMetadata(
          CamerasController,
          'updateLprSettings',
          PERMISSIONS_KEY,
        ),
      ).toEqual(['cameras.enable-ia']);
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        CamerasController,
        'updateLprSettings',
      ) as Record<string, { index: number; data?: string; pipes?: unknown[] }>;
      const idArg = Object.values(args).find((arg) => arg.data === 'id');
      expect(idArg?.pipes).toEqual([ParseUuidLowercasePipe]);
      const paramTypes = Reflect.getMetadata(
        'design:paramtypes',
        CamerasController.prototype,
        'updateLprSettings',
      ) as unknown[];
      expect(paramTypes[1]).toBe(UpdateLprSettingsDto);
    });

    it('PATCH está auditado', () => {
      expect(
        handlerMetadata(CamerasController, 'updateLprSettings', AUDITABLE_KEY),
      ).toEqual(
        expect.objectContaining({
          module: AuditModule.CAMERAS,
          action: AuditAction.UPDATE,
        }),
      );
    });

    it('GET es configuración de vigilancia: cameras.update', () => {
      expect(
        handlerMetadata(CamerasController, 'getLprSettings', PERMISSIONS_KEY),
      ).toEqual(['cameras.update']);
    });

    it('delegan en el servicio (acotado al tenant) y no registran la cámara en el worker', async () => {
      const updateLprSettings = jest.fn().mockResolvedValue({ id: CAMERA_ID });
      const getLprSettings = jest.fn().mockResolvedValue({ id: CAMERA_ID });
      const registerCamera = jest.fn();
      const lprController = new CamerasController(
        {
          updateLprSettings,
          getLprSettings,
          registerCamera,
        } as unknown as CamerasService,
        noStatus,
      );
      const dto = Object.assign(new UpdateLprSettingsDto(), {
        action: 'register' as const,
      });

      await lprController.updateLprSettings(CAMERA_ID, dto, {});
      await lprController.getLprSettings(CAMERA_ID);

      expect(updateLprSettings).toHaveBeenCalledWith(CAMERA_ID, dto);
      expect(getLprSettings).toHaveBeenCalledWith(CAMERA_ID);
      expect(registerCamera).not.toHaveBeenCalled();
    });
  });

  it('el controller corre AuthorizationGuard (los permisos se evalúan)', () => {
    expect(classMetadata(CamerasController, GUARDS_METADATA)).toEqual([
      AuthGuard,
      AuthorizationGuard,
    ]);
  });
});
