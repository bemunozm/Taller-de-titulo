import {
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AuthGuard } from '../auth/auth.guard';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import { MANUAL_OPEN_PERMISSION } from '../common/constants/default-permissions.constant';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { User } from '../users/entities/user.entity';
import { GateSafetyController } from './gate-safety.controller';
import { GateSafetyService } from './gate-safety.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '1c6e7e46-3a7b-4a64-8e27-6c9a4f4d1b02';

interface TestActor {
  id: string;
  permissions: string[];
  tenantContext: TenantContext;
}

const tenant = (organizationId: string | null, isSuperAdmin = false) => ({
  organizationId,
  isSuperAdmin,
});

const ACTORS: Record<string, TestActor> = {
  aprobador: {
    id: 'u1',
    permissions: ['detections.approve'],
    tenantContext: tenant(ORG_A),
  },
  abridor: {
    id: 'u2',
    permissions: [MANUAL_OPEN_PERMISSION],
    tenantContext: tenant(ORG_A),
  },
  otroCondominio: {
    id: 'u3',
    permissions: [MANUAL_OPEN_PERMISSION],
    tenantContext: tenant(ORG_B),
  },
  sinPermiso: {
    id: 'u4',
    permissions: ['visits.read'],
    tenantContext: tenant(ORG_A),
  },
  superadmin: {
    id: 'root',
    permissions: ['detections.approve'],
    tenantContext: tenant(null, true),
  },
};

/** `GET /api/v1/gate-safety/status` con AuthorizationGuard, throttler y tenant REALES. */
describe('GET /gate-safety/status', () => {
  let app: INestApplication<App>;
  let status: jest.Mock;

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
        tenantContext?: TenantContext;
      }>();
      const actor = ACTORS[req.headers['x-test-actor'] ?? ''];
      if (!actor) throw new UnauthorizedException();
      req.user = {
        id: actor.id,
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
    status = jest.fn().mockResolvedValue('clear');
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [GateSafetyController],
      providers: [
        TenantContextService,
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: DataSource, useValue: { query: jest.fn() } },
        { provide: getRepositoryToken(User), useValue: {} },
        {
          provide: OrganizationMembershipService,
          useValue: { getOrganizationIdForUser: jest.fn() },
        },
        { provide: GateSafetyService, useValue: { status } },
      ],
    })
      .overrideGuard(ServiceApiKeyGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  const get = (actor: string | null) => {
    const req = request(app.getHttpServer()).get('/api/v1/gate-safety/status');
    return actor ? req.set('x-test-actor', actor) : req;
  };

  it('sin sesión: 401', async () => {
    await get(null).expect(401);
    expect(status).not.toHaveBeenCalled();
  });

  it('sin detections.approve ni access.manual-open: 403', async () => {
    await get('sinPermiso').expect(403);
    expect(status).not.toHaveBeenCalled();
  });

  it.each(['aprobador', 'abridor'])(
    '%s (cualquiera de los dos permisos): 200 { status } del condominio de la sesión',
    async (actor) => {
      const res = await get(actor).expect(200);
      expect(res.body).toEqual({ status: 'clear' });
      expect(status).toHaveBeenCalledWith(ORG_A);
    },
  );

  it.each(['not-configured', 'clear', 'occupied', 'no-signal'])(
    'devuelve el estado CRUDO %s (no pliega no-signal a occupied)',
    async (value) => {
      status.mockResolvedValue(value);
      const res = await get('abridor').expect(200);
      expect(res.body).toEqual({ status: value });
    },
  );

  it('aislamiento: cada usuario consulta SOLO su condominio; no hay parámetro para elegir otro', async () => {
    await get('otroCondominio').expect(200);
    expect(status).toHaveBeenCalledWith(ORG_B);
    await request(app.getHttpServer())
      .get(`/api/v1/gate-safety/status?organizationId=${ORG_B}`)
      .set('x-test-actor', 'abridor')
      .expect(200);
    expect(status).toHaveBeenLastCalledWith(ORG_A);
  });

  it('super-admin sin condominio propio: not-configured, sin consultar', async () => {
    const res = await get('superadmin').expect(200);
    expect(res.body).toEqual({ status: 'not-configured' });
    expect(status).not.toHaveBeenCalled();
  });

  it('rate limit por usuario: 300 por minuto, el 301 responde 429; otro usuario no lo comparte', async () => {
    for (let i = 0; i < 300; i += 1) {
      await get('abridor').expect(200);
    }
    await get('abridor').expect(429);
    await get('aprobador').expect(200);
  });
});
