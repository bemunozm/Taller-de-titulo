import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AuditInterceptor } from './audit.interceptor';
import type { AuditService } from '../audit.service';
import type { AuditableOptions } from '../decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../entities/audit-log.entity';
import { cameraAuditSnapshot, vehicleAuditSnapshot } from '../audit-snapshots';
import type { OrganizationMembershipService } from '../../organization-membership/organization-membership.service';

interface FakeRequest {
  user?: { id: string };
  tenantContext?: { organizationId: string | null; isSuperAdmin: boolean };
  params: { id?: string; hubId?: string };
  body?: { type?: unknown };
  headers: Record<string, string>;
  url: string;
  method: string;
  oldValue?: unknown;
  auditNewValue?: unknown;
}

/**
 * Rediseño de Auditoría: `entityLabel` (texto legible sin nombres de
 * personas), `newValue` como instantánea y `oldValue` redactado.
 */
describe('AuditInterceptor — entityLabel y valor anterior', () => {
  let auditService: { log: jest.Mock };

  function interceptorFor(config: AuditableOptions): AuditInterceptor {
    auditService = { log: jest.fn().mockResolvedValue(undefined) };
    return new AuditInterceptor(
      { get: () => config } as unknown as Reflector,
      auditService as unknown as AuditService,
      {
        getOrganizationIdForUser: jest.fn().mockResolvedValue(null),
      } as unknown as OrganizationMembershipService,
    );
  }

  function request(overrides: Partial<FakeRequest> = {}): FakeRequest {
    return {
      user: { id: 'user-1' },
      tenantContext: { organizationId: 'org-1', isSuperAdmin: false },
      params: { id: 'target-1' },
      headers: {},
      url: '/x/target-1',
      method: 'PATCH',
      ...overrides,
    };
  }

  async function run(
    interceptor: AuditInterceptor,
    req: FakeRequest,
    handler: CallHandler,
  ): Promise<Record<string, unknown>> {
    const context = {
      getHandler: () => () => undefined,
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({ statusCode: 200 }),
      }),
    } as unknown as ExecutionContext;
    await lastValueFrom(interceptor.intercept(context, handler)).catch(
      () => undefined,
    );
    for (let i = 0; i < 5 && auditService.log.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const [[entry]] = auditService.log.mock.calls as Array<
      [Record<string, unknown>]
    >;
    return entry;
  }

  const CAMERA: AuditableOptions = {
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Configuración de cámara actualizada',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraAuditSnapshot,
  };

  it('cámara: el nombre de la respuesta queda en entityLabel', async () => {
    const entry = await run(interceptorFor(CAMERA), request(), {
      handle: () => of({ id: 'c1', name: 'Portón norte', active: true }),
    });

    expect(entry.entityLabel).toBe('Portón norte');
  });

  it('newValue es la instantánea (no la respuesta completa) y no filtra la URL de origen', async () => {
    const entry = await run(interceptorFor(CAMERA), request(), {
      handle: () =>
        of({
          id: 'c1',
          name: 'Portón norte',
          active: false,
          encryptedSourceUrl: 'rtsp://admin:clave@10.0.0.1/s',
          guardianZones: [{ points: [1, 2, 3] }],
        }),
    });

    expect(entry.newValue).toEqual({
      id: 'c1',
      name: 'Portón norte',
      active: false,
    });
    expect(JSON.stringify(entry)).not.toContain('clave');
  });

  it('oldValue: la instantánea del handler, redactada; DELETE conserva qué se eliminó', async () => {
    const req = request({ method: 'DELETE' });
    const entry = await run(
      interceptorFor({
        ...CAMERA,
        action: AuditAction.DELETE,
        captureResponse: false,
      }),
      req,
      {
        handle: () => {
          req.oldValue = cameraAuditSnapshot({
            id: 'c1',
            name: 'Portón norte',
            active: true,
          });
          return of({ message: 'ok' });
        },
      },
    );

    expect(entry.oldValue).toEqual({
      id: 'c1',
      name: 'Portón norte',
      active: true,
    });
    expect(entry.entityLabel).toBe('Portón norte');
  });

  it('vehículo: la patente va ENMASCARADA en el rótulo, el newValue y el oldValue', async () => {
    const req = request();
    const entry = await run(
      interceptorFor({
        module: AuditModule.VEHICLES,
        action: AuditAction.UPDATE,
        entityType: 'Vehicle',
        description: 'Información de vehículo actualizada',
        captureOldValue: true,
        captureResponse: true,
        snapshot: vehicleAuditSnapshot,
      }),
      req,
      {
        handle: () => {
          req.oldValue = vehicleAuditSnapshot({
            id: 'v1',
            plate: 'ABCD12',
            color: 'Rojo',
          });
          return of({ id: 'v1', plate: 'ABCD12', color: 'Azul' });
        },
      },
    );

    expect(entry.entityLabel).toBe('AB**12');
    expect(JSON.stringify(entry)).not.toContain('ABCD12');
    expect(entry.oldValue).toMatchObject({ plate: 'AB**12', color: 'Rojo' });
    expect(entry.newValue).toMatchObject({ plate: 'AB**12', color: 'Azul' });
  });

  it('usuario: sin rótulo aunque la respuesta traiga nombre y email', async () => {
    const entry = await run(
      interceptorFor({
        module: AuditModule.USERS,
        action: AuditAction.UPDATE,
        entityType: 'User',
        description: 'Información de usuario actualizada',
        captureResponse: true,
      }),
      request(),
      { handle: () => of({ id: 'u1', name: 'Ana Pérez', email: 'ana@x.cl' }) },
    );

    expect(entry.entityLabel).toBeNull();
    expect(JSON.stringify(entry)).not.toContain('Ana Pérez');
  });

  it('visita: la unidad si está a la vista; nunca el nombre del visitante', async () => {
    const entry = await run(
      interceptorFor({
        module: AuditModule.VISITS,
        action: AuditAction.UPDATE,
        entityType: 'Visit',
        description: 'Información de visita actualizada',
        captureResponse: true,
      }),
      request(),
      {
        handle: () =>
          of({
            id: 'vis-1',
            visitorName: 'Juan Pérez',
            family: { unit: { identifier: 'A-101' } },
          }),
      },
    );

    expect(entry.entityLabel).toBe('Unidad A-101');
    expect(JSON.stringify(entry)).not.toContain('Juan');
  });

  it('hub: el hubId de la ruta cuando la respuesta no trae nombre', async () => {
    const entry = await run(
      interceptorFor({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.UPDATE,
        entityType: 'HubReboot',
        description: 'Reinicio remoto de un módulo de acceso',
      }),
      request({ params: { hubId: 'hub-001' } }),
      { handle: () => of({ ok: true }) },
    );

    expect(entry.entityLabel).toBe('hub-001');
  });

  it('apertura manual: portón o puerta según el tipo del body', async () => {
    const entry = await run(
      interceptorFor({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.CREATE,
        entityType: 'ManualAccessOpen',
        description: 'Apertura manual de acceso desde la web',
      }),
      request({ body: { type: 'pedestrian' } }),
      { handle: () => of({ delivered: true, modules: 1 }) },
    );

    expect(entry.entityLabel).toBe('Puerta peatonal');
  });

  it('un intento fallido se rotula con el estado anterior y NO guarda oldValue/newValue', async () => {
    const req = request({
      oldValue: cameraAuditSnapshot({ id: 'c1', name: 'Portón norte' }),
    });
    const entry = await run(interceptorFor(CAMERA), req, {
      handle: () => throwError(() => new Error('boom')),
    });

    expect(entry.entityLabel).toBe('Portón norte');
    expect(entry).not.toHaveProperty('oldValue');
    expect(entry).not.toHaveProperty('newValue');
    expect(String(entry.description)).toContain('FAILED');
  });

  it('sin entityType: entityLabel nulo', async () => {
    const entry = await run(
      interceptorFor({
        module: AuditModule.DETECTIONS,
        action: AuditAction.READ,
        description: 'Consulta del recorte de una patente',
      }),
      request(),
      { handle: () => of({}) },
    );

    expect(entry.entityLabel).toBeNull();
  });
});
