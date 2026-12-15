import {
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AuditSearchRecorder } from '../audit/audit-search-recorder';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import { AuthGuard } from '../auth/auth.guard';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import { MANUAL_OPEN_PERMISSION } from '../common/constants/default-permissions.constant';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { User } from '../users/entities/user.entity';
import { DetectionsController } from './detections.controller';
import { DetectionsService } from './detections.service';

const FRONTEND_URL = 'https://app.vigilia.test';
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ATTEMPT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const URL = `/api/v1/detections/pending/${ATTEMPT_ID}/respond`;

interface TestActor {
  id: string;
  permissions: string[];
  tenantContext: TenantContext;
}

const TENANT_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };
const ACTORS: Record<string, TestActor> = {
  conserje: {
    id: 'conserje-a',
    permissions: ['detections.approve', MANUAL_OPEN_PERMISSION],
    tenantContext: TENANT_A,
  },
  otro: {
    id: 'conserje-b',
    permissions: ['detections.approve', MANUAL_OPEN_PERMISSION],
    tenantContext: TENANT_A,
  },
  // Can answer pending passes but not open the gate.
  sinApertura: {
    id: 'seguridad-a',
    permissions: ['detections.approve'],
    tenantContext: TENANT_A,
  },
  residente: {
    id: 'residente-a',
    permissions: ['detections.read'],
    tenantContext: TENANT_A,
  },
};

/**
 * `PATCH /detections/pending/:id/respond` por HTTP con `AuthorizationGuard`,
 * `BrowserSessionGuard`, `ValidationPipe`, throttler y auditoría REALES (la
 * sesión es un doble que lee `x-test-actor`; el servicio es un doble: su
 * lógica se prueba en `detections-pending-approval.spec.ts`).
 */
describe('PATCH /detections/pending/:id/respond (HTTP)', () => {
  let app: INestApplication<App>;
  let respond: jest.Mock;

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
        tenantContext?: TenantContext;
      }>();
      const actor = ACTORS[req.headers['x-test-actor'] ?? ''];
      if (!actor) {
        throw new UnauthorizedException();
      }
      req.user = {
        id: actor.id,
        name: actor.id,
        roles: [
          {
            name: 'Rol',
            permissions: actor.permissions.map((name) => ({ name })),
          },
        ],
        family: null,
      };
      req.tenantContext = actor.tenantContext;
      return true;
    },
  };

  beforeEach(async () => {
    respond = jest.fn().mockResolvedValue({
      attempt: { id: ATTEMPT_ID, decision: 'Permitido' },
      decision: 'approved',
      gate: { opened: true, modules: 1 },
    });
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [DetectionsController],
      providers: [
        TenantContextService,
        AuditSearchRecorder,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string): string | undefined =>
              key === 'FRONTEND_URL' ? FRONTEND_URL : undefined,
          },
        },
        { provide: DataSource, useValue: { query: jest.fn() } },
        { provide: getRepositoryToken(User), useValue: {} },
        {
          provide: AuditService,
          useValue: { log: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: OrganizationMembershipService,
          useValue: { getOrganizationIdForUser: jest.fn() },
        },
        {
          provide: DetectionsService,
          useValue: { respondToPendingDetection: respond },
        },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .overrideGuard(ServiceApiKeyGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const expressApp =
      moduleRef.createNestApplication<NestExpressApplication>();
    expressApp.setGlobalPrefix('api/v1');
    expressApp.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await expressApp.init();
    app = expressApp;
  });

  afterEach(async () => {
    await app?.close();
  });

  function patch(actor: string | null, body: Record<string, unknown>) {
    const req = request(app.getHttpServer())
      .patch(URL)
      .set('Origin', FRONTEND_URL);
    return (actor ? req.set('x-test-actor', actor) : req).send(body);
  }

  it('sin sesión: 401 y no responde', async () => {
    expect((await patch(null, { decision: 'approved' })).status).toBe(401);
    expect(respond).not.toHaveBeenCalled();
  });

  it('anti-CSRF: JSON sin Origin -> 403; otro Origin -> 403; form urlencoded -> 415', async () => {
    const base = () =>
      request(app.getHttpServer()).patch(URL).set('x-test-actor', 'conserje');

    expect((await base().send({ decision: 'approved' })).status).toBe(403);
    expect(
      (
        await base()
          .set('Origin', 'https://evil.vigilia.test')
          .send({ decision: 'approved' })
      ).status,
    ).toBe(403);
    expect(
      (
        await base()
          .set('Origin', FRONTEND_URL)
          .type('form')
          .send('decision=approved')
      ).status,
    ).toBe(415);
    expect(respond).not.toHaveBeenCalled();
  });

  it('sin detections.approve (residente): 403 y no responde', async () => {
    expect((await patch('residente', { decision: 'approved' })).status).toBe(
      403,
    );
    expect(respond).not.toHaveBeenCalled();
  });

  it('con apertura manual: el servicio recibe canOpenGate=true y el cuerpo trae { attempt, decision, gate }', async () => {
    const response = await patch('conserje', { decision: 'approved' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attempt: { id: ATTEMPT_ID, decision: 'Permitido' },
      decision: 'approved',
      gate: { opened: true, modules: 1 },
    });
    expect(respond).toHaveBeenCalledWith(
      ATTEMPT_ID,
      { id: 'conserje-a', name: 'conserje-a', canOpenGate: true },
      { decision: 'approved' },
      TENANT_A,
    );
  });

  it('sin access.manual-open: la petición llega al servicio con canOpenGate=false (el servicio responde 403 al aprobar)', async () => {
    await patch('sinApertura', { decision: 'denied' });

    expect(respond).toHaveBeenCalledWith(
      ATTEMPT_ID,
      expect.objectContaining({ id: 'seguridad-a', canOpenGate: false }),
      { decision: 'denied' },
      TENANT_A,
    );
  });

  it('openGate:false llega al servicio; sin él el DTO no lo trae; un valor no booleano da 400', async () => {
    expect(
      (await patch('sinApertura', { decision: 'approved', openGate: false }))
        .status,
    ).toBe(200);
    expect(respond).toHaveBeenLastCalledWith(
      ATTEMPT_ID,
      expect.objectContaining({ id: 'seguridad-a', canOpenGate: false }),
      { decision: 'approved', openGate: false },
      TENANT_A,
    );

    respond.mockClear();
    expect(
      (await patch('conserje', { decision: 'approved', openGate: 'no' }))
        .status,
    ).toBe(400);
    expect(respond).not.toHaveBeenCalled();
  });

  it('response de más de 200 caracteres: 400 y no responde', async () => {
    const response = await patch('conserje', {
      decision: 'approved',
      response: 'x'.repeat(201),
    });

    expect(response.status).toBe(400);
    expect(respond).not.toHaveBeenCalled();
  });

  it('rate limit: 10 por minuto por usuario; el 11 responde 429 sin llegar al servicio', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await patch('conserje', { decision: 'approved' })).status);
    }

    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(respond).toHaveBeenCalledTimes(10);
  });

  it('el límite es por usuario: otro conserje no lo comparte', async () => {
    for (let i = 0; i < 10; i++) {
      await patch('conserje', { decision: 'approved' });
    }

    expect((await patch('conserje', { decision: 'approved' })).status).toBe(
      429,
    );
    expect((await patch('otro', { decision: 'approved' })).status).toBe(200);
  });
});
