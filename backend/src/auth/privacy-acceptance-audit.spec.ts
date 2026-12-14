import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import type { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import type { OrganizationMembershipService } from '../organization-membership/organization-membership.service';

// better-auth es ESM puro (Jest no lo carga con require): como en
// scheduled-jobs.boot.spec.ts, se reemplaza la instancia por un doble.
jest.mock('./better-auth', () => ({
  auth: {
    options: { basePath: '/api/auth' },
    api: {},
    handler: jest.fn(),
    $context: new Promise(() => undefined),
  },
}));
jest.mock('ai', () => ({ tool: jest.fn(), ToolLoopAgent: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  createOpenAI: jest.fn(() => jest.fn(() => ({ modelId: 'test' }))),
}));

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';

/**
 * La aceptación de la política de privacidad queda en la bitácora con la
 * versión, la IP y el user-agent (requisito de trazabilidad del onboarding):
 * se prueba con el decorador REAL de `AuthController` y el `AuditInterceptor`
 * REAL.
 */
describe('auditoría de la aceptación de la política y del cierre del onboarding', () => {
  let log: jest.Mock;
  let interceptor: AuditInterceptor;

  beforeEach(() => {
    log = jest.fn().mockResolvedValue(undefined);
    interceptor = new AuditInterceptor(
      new Reflector(),
      { log } as unknown as AuditService,
      {
        getOrganizationIdForUser: jest.fn().mockResolvedValue(ORG),
      } as unknown as OrganizationMembershipService,
    );
  });

  /** La request de la sesión de `u1`; el handler real puede dejarle `auditEntityId`. */
  function sessionRequest(): Record<string, unknown> {
    return {
      user: { id: 'u1' },
      tenantContext: { organizationId: ORG, isSuperAdmin: false },
      params: {},
      headers: { 'user-agent': 'Mozilla/5.0 (Test)' },
      ip: '203.0.113.7',
      url: '/api/v1/auth/onboarding/accept-privacy',
      method: 'POST',
    };
  }

  async function runHandler(
    handler: () => unknown,
    response: unknown,
    request: Record<string, unknown> = sessionRequest(),
  ): Promise<Record<string, unknown>> {
    const context = {
      getHandler: () => handler,
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ statusCode: 200 }),
      }),
    } as unknown as ExecutionContext;
    await lastValueFrom(
      interceptor.intercept(context, {
        handle: () => of(response),
      } as CallHandler),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toHaveBeenCalledTimes(1);
    const [[entry]] = log.mock.calls as [[Record<string, unknown>]];
    return entry;
  }

  it('accept-privacy: módulo PRIVACY, versión aceptada, fecha, IP y user-agent', async () => {
    const { AuthController } =
      jest.requireActual<typeof import('./auth.controller')>(
        './auth.controller',
      );

    // Se ejecuta el handler REAL (con un servicio doble): es él quien deja la
    // entidad auditada, porque la ruta no lleva `:id` ni la respuesta `id`.
    const acceptedAt = new Date('2026-12-02T10:00:00.000Z');
    const request = sessionRequest();
    const response: unknown = await (
      AuthController.prototype.acceptPrivacy as unknown as (
        this: unknown,
        dto: { version: string; termsVersion: string },
        req: Record<string, unknown>,
      ) => Promise<unknown>
    ).call(
      {
        authService: {
          acceptPrivacyPolicy: jest.fn().mockResolvedValue({
            version: '3.0',
            acceptedAt,
            termsVersion: '2.0',
            termsAcceptedAt: acceptedAt,
          }),
        },
      },
      { version: '3.0', termsVersion: '2.0' },
      request,
    );

    const entry = await runHandler(
      // El handler se pasa SIN enlazar: el Reflector lee su metadata (@Auditable).
      // eslint-disable-next-line @typescript-eslint/unbound-method
      AuthController.prototype.acceptPrivacy as () => unknown,
      response,
      request,
    );

    expect(entry).toMatchObject({
      module: AuditModule.PRIVACY,
      action: AuditAction.UPDATE,
      entityType: 'User',
      // La entidad auditada es el propio usuario.
      entityId: 'u1',
      userId: 'u1',
      organizationId: ORG,
    });
    // Quedan las DOS versiones aceptadas (política y términos).
    expect(entry.newValue).toMatchObject({
      version: '3.0',
      termsVersion: '2.0',
    });
    expect(entry.metadata).toMatchObject({
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (Test)',
    });
  });

  it('complete: módulo AUTH, acción UPDATE, con IP y user-agent', async () => {
    const { AuthController } =
      jest.requireActual<typeof import('./auth.controller')>(
        './auth.controller',
      );

    const entry = await runHandler(
      // El handler se pasa SIN enlazar: el Reflector lee su metadata (@Auditable).
      // eslint-disable-next-line @typescript-eslint/unbound-method
      AuthController.prototype.completeOnboarding as () => unknown,
      { onboardingCompletedAt: new Date('2026-12-02T10:00:00.000Z') },
    );

    expect(entry).toMatchObject({
      module: AuditModule.AUTH,
      action: AuditAction.UPDATE,
      entityType: 'User',
      userId: 'u1',
    });
    expect(entry.metadata).toMatchObject({
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (Test)',
    });
  });
});
