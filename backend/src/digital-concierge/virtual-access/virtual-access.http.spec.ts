import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  type INestApplication,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../../auth/auth.guard';
import { AuthorizationGuard } from '../../auth/guards/authorization.guard';
import { THROTTLER_MODULE_OPTIONS } from '../../common/rate-limit/rate-limit.policies';
import { DEFAULT_ROLES } from '../../common/constants/default-roles.constant';
import { TenantContextService } from '../../common/tenant/tenant-context.service';
import { User } from '../../users/entities/user.entity';
import { VirtualAccessController } from './virtual-access.controller';
import { VirtualAccessService } from './virtual-access.service';
import { VisitorSessionController } from './visitor-session.controller';
import { VisitorSessionService } from './visitor-session.service';

/** Contrato HTTP de los controladores del kiosco virtual (guards, DTO y throttler reales). */
describe('Acceso virtual (HTTP)', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const ACCESS_TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';
  const STATUS = {
    condominiumName: 'Condominio San Lorenzo',
    enabled: true,
    accessToken: ACCESS_TOKEN,
    createdAt: '2026-12-15T12:00:00.000Z',
    rotatedAt: null,
  };

  function systemRole(name: string): {
    name: string;
    permissions: Array<{ name: string }>;
  } {
    const role = DEFAULT_ROLES.find((definition) => definition.name === name);
    if (!role) {
      throw new Error(`Rol de sistema ${name} no encontrado`);
    }
    return {
      name,
      permissions: role.permissions.map((permission) => ({
        name: permission,
      })),
    };
  }

  const USERS: Record<
    string,
    {
      id: string;
      roles: Array<{ name: string; permissions: Array<{ name: string }> }>;
    }
  > = {
    // Permisos REALES de cada rol de sistema (DEFAULT_ROLES), no copias a mano.
    admin: {
      id: 'admin-1',
      roles: [systemRole('Administrador')],
    },
    conserje: {
      id: 'conserje-1',
      roles: [systemRole('Conserje')],
    },
    resident: {
      id: 'resident-1',
      roles: [{ name: 'Residente', permissions: [{ name: 'visits.read' }] }],
    },
  };

  /** Sesión humana simulada con el header `x-test-user` (sin él, 401). */
  class FakeAuthGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
      }>();
      const user = USERS[req.headers['x-test-user'] ?? ''];
      if (!user) {
        throw new UnauthorizedException();
      }
      req.user = user;
      return true;
    }
  }

  let app: INestApplication<App>;
  let virtualAccess: Record<
    'getStatus' | 'enable' | 'rotate' | 'disable',
    jest.Mock
  >;
  let visitorSessions: { open: jest.Mock };
  let requireOrganizationId: jest.Mock;

  beforeEach(async () => {
    virtualAccess = {
      getStatus: jest.fn().mockResolvedValue(STATUS),
      enable: jest.fn().mockResolvedValue(STATUS),
      rotate: jest.fn().mockResolvedValue(STATUS),
      disable: jest
        .fn()
        .mockResolvedValue({ ...STATUS, enabled: false, accessToken: null }),
    };
    visitorSessions = {
      open: jest.fn().mockResolvedValue({
        visitorToken: 'vt1.x.y',
        expiresAt: '2026-12-15T12:20:00.000Z',
        condominium: { name: 'Condominio San Lorenzo' },
      }),
    };
    requireOrganizationId = jest.fn().mockResolvedValue(ORG);

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [VirtualAccessController, VisitorSessionController],
      providers: [
        AuthorizationGuard,
        { provide: getRepositoryToken(User), useValue: {} },
        { provide: VirtualAccessService, useValue: virtualAccess },
        { provide: VisitorSessionService, useValue: visitorSessions },
        {
          provide: TenantContextService,
          useValue: { requireOrganizationId },
        },
      ],
    })
      // `@UseGuards(AuthGuard)` instancia el guard del controlador: se reemplaza así.
      .overrideGuard(AuthGuard)
      .useClass(FakeAuthGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  describe('gestión (administrador del condominio)', () => {
    const asAdmin = { 'x-test-user': 'admin' };

    it('GET: estado con { enabled, accessToken, createdAt, rotatedAt }', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/concierge/virtual-access')
        .set(asAdmin)
        .expect(200);

      expect(response.body).toEqual(STATUS);
      expect(virtualAccess.getStatus).toHaveBeenCalledWith(ORG);
    });

    it.each([
      ['enable', 'enable'],
      ['rotate', 'rotate'],
      ['disable', 'disable'],
    ] as const)(
      'POST /%s -> 200, con el condominio del usuario y su id como actor',
      async (path, method) => {
        await request(app.getHttpServer())
          .post(`/api/v1/concierge/virtual-access/${path}`)
          .set(asAdmin)
          .expect(200);

        expect(virtualAccess[method]).toHaveBeenCalledWith(ORG, 'admin-1');
      },
    );

    it.each([
      ['GET', '/api/v1/concierge/virtual-access'],
      ['POST', '/api/v1/concierge/virtual-access/enable'],
      ['POST', '/api/v1/concierge/virtual-access/rotate'],
      ['POST', '/api/v1/concierge/virtual-access/disable'],
    ])(
      '%s %s sin sesión -> 401; residente y Conserje -> 403',
      async (method, url) => {
        const call = (headers: Record<string, string>) =>
          request(app.getHttpServer())
            [method.toLowerCase() as 'get'](url)
            .set(headers);

        await call({}).expect(401);
        await call({ 'x-test-user': 'resident' }).expect(403);
        // El Conserje tiene digital-concierge.manage pero NO el permiso del acceso virtual.
        await call({ 'x-test-user': 'conserje' }).expect(403);
        expect(virtualAccess.getStatus).not.toHaveBeenCalled();
        expect(virtualAccess.enable).not.toHaveBeenCalled();
        expect(virtualAccess.rotate).not.toHaveBeenCalled();
        expect(virtualAccess.disable).not.toHaveBeenCalled();
      },
    );

    it('un usuario sin condominio (p. ej. super admin) -> 403 del tenant', async () => {
      requireOrganizationId.mockRejectedValue(new ForbiddenException());

      await request(app.getHttpServer())
        .post('/api/v1/concierge/virtual-access/rotate')
        .set(asAdmin)
        .expect(403);
      expect(virtualAccess.rotate).not.toHaveBeenCalled();
    });

    it('rate limit por usuario: 20 por minuto, el 21 -> 429', async () => {
      for (let i = 0; i < 20; i += 1) {
        await request(app.getHttpServer())
          .get('/api/v1/concierge/virtual-access')
          .set(asAdmin)
          .expect(200);
      }
      await request(app.getHttpServer())
        .get('/api/v1/concierge/virtual-access')
        .set(asAdmin)
        .expect(429);
    });
  });

  describe('POST /concierge/visitor/sessions (pública)', () => {
    const URL = '/api/v1/concierge/visitor/sessions';

    it('sin sesión ni hub: 200 con { visitorToken, expiresAt, condominium }', async () => {
      const response = await request(app.getHttpServer())
        .post(URL)
        .send({ accessToken: ACCESS_TOKEN })
        .expect(200);

      expect(response.body).toEqual({
        visitorToken: 'vt1.x.y',
        expiresAt: '2026-12-15T12:20:00.000Z',
        condominium: { name: 'Condominio San Lorenzo' },
      });
      expect(visitorSessions.open).toHaveBeenCalledWith(
        ACCESS_TOKEN,
        expect.any(String),
        undefined,
      );
    });

    it('renovación: el header X-Visitor-Token llega al servicio (nunca un visitorId en el body)', async () => {
      await request(app.getHttpServer())
        .post(URL)
        .set('X-Visitor-Token', 'vt1.actual.firma')
        .send({ accessToken: ACCESS_TOKEN })
        .expect(200);

      expect(visitorSessions.open).toHaveBeenCalledWith(
        ACCESS_TOKEN,
        expect.any(String),
        'vt1.actual.firma',
      );

      await request(app.getHttpServer())
        .post(URL)
        .send({
          accessToken: ACCESS_TOKEN,
          visitorId: 'AAAAAAAAAAAAAAAAAAAAAA',
        })
        .expect(400);
    });

    it('token desconocido: el 404 genérico del servicio llega tal cual', async () => {
      visitorSessions.open.mockRejectedValue(
        new NotFoundException('Este acceso no está disponible.'),
      );

      const response = await request(app.getHttpServer())
        .post(URL)
        .send({ accessToken: 'ZzYyXxWwVvUuTtSsRrQqPp' })
        .expect(404);

      expect(JSON.stringify(response.body)).not.toContain('ZzYyXx');
    });

    it.each([
      ['ausente', {}],
      ['número', { accessToken: 123 }],
      ['muy largo', { accessToken: 'a'.repeat(129) }],
      ['campo extra', { accessToken: ACCESS_TOKEN, otro: 1 }],
    ])('body %s -> 400 sin llamar al servicio', async (_label, body) => {
      await request(app.getHttpServer()).post(URL).send(body).expect(400);
      expect(visitorSessions.open).not.toHaveBeenCalled();
    });

    it('rate limit por IP: 10 por minuto, el 11 -> 429', async () => {
      for (let i = 0; i < 10; i += 1) {
        await request(app.getHttpServer())
          .post(URL)
          .send({ accessToken: ACCESS_TOKEN })
          .expect(200);
      }
      await request(app.getHttpServer())
        .post(URL)
        .send({ accessToken: ACCESS_TOKEN })
        .expect(429);
    });
  });
});
