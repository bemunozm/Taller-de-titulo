import {
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  type NestInterceptor,
  ValidationPipe,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { Observable } from 'rxjs';
import { UsersController } from './users.controller';
import { ThrottlerModule } from '@nestjs/throttler';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { UsersQueryService } from './users-query.service';
import { UsersService } from './users.service';
import { MediaService } from '../storage/media.service';
import { Readable } from 'node:stream';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { TenantActor } from '../common/tenant/tenant-actor';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const USER_ID = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

/** Lo que dejaría `AuthGuard`: el usuario con sus roles y permisos. */
const ADMIN_USER = {
  id: 'admin-a',
  roles: [
    {
      name: 'Administrador',
      permissions: [{ name: 'users.read' }, { name: 'condominium.view-all' }],
    },
  ],
};

/** Réplica de `TenantInterceptor` (global en la app). */
class FakeTenantInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context
      .switchToHttp()
      .getRequest<{ tenantContext?: TenantContext }>();
    req.tenantContext = { organizationId: ORG_A, isSuperAdmin: false };
    return next.handle();
  }
}

/**
 * Fase 4 · P5.A (D12): el controller arma el actor (`@CurrentActor()`) con el
 * usuario y el `tenantContext` de la request y llama a las variantes
 * `*ForActor`. `POST /users` ya no existe.
 */
describe('UsersController (HTTP)', () => {
  let app: INestApplication<App> | undefined;
  let usersService: {
    findAllForActor: jest.Mock;
    findOneForActor: jest.Mock;
    updateForActor: jest.Mock;
    removeForActor: jest.Mock;
    disableForActor: jest.Mock;
    enableForActor: jest.Mock;
    createAccountByAdminWithStatus: jest.Mock;
    resendActivationForActor: jest.Mock;
    findProfilePictureKeyForActor: jest.Mock;
  };
  let usersQuery: { list: jest.Mock };
  let media: { readImage: jest.Mock };

  beforeEach(async () => {
    usersService = {
      findAllForActor: jest.fn().mockResolvedValue([]),
      findOneForActor: jest.fn().mockResolvedValue({ id: USER_ID }),
      updateForActor: jest.fn().mockResolvedValue({ id: USER_ID }),
      removeForActor: jest.fn().mockResolvedValue({ affected: 1 }),
      disableForActor: jest.fn().mockResolvedValue({ affected: 1 }),
      enableForActor: jest.fn().mockResolvedValue({ affected: 1 }),
      createAccountByAdminWithStatus: jest.fn().mockResolvedValue({
        user: { id: USER_ID },
        activationEmailSent: true,
      }),
      resendActivationForActor: jest.fn().mockResolvedValue({
        activationEmailSent: true,
      }),
      findProfilePictureKeyForActor: jest
        .fn()
        .mockResolvedValue('users/k/profile/p.png'),
    };
    usersQuery = {
      list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    };
    media = {
      readImage: jest.fn().mockResolvedValue({
        stream: Readable.from([Buffer.from([0x89, 0x50, 0x4e, 0x47])]),
        contentType: 'image/png',
        contentLength: 4,
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: usersService },
        { provide: UsersQueryService, useValue: usersQuery },
        { provide: MediaService, useValue: media },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest<{ user?: unknown }>().user =
            ADMIN_USER;
          return true;
        },
      })
      .overrideGuard(AuthorizationGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalInterceptors(new FakeTenantInterceptor());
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

  function server(): App {
    if (!app) {
      throw new Error('app no inicializada');
    }
    return app.getHttpServer();
  }

  it('POST /users se retiró -> 404', async () => {
    await request(server())
      .post('/api/v1/users')
      .send({ rut: '1-9', name: 'X', email: 'x@x.cl', password: 'x' })
      .expect(404);
  });

  it('GET /users pasa la query y el actor (usuario + tenantContext) al listado paginado', async () => {
    await request(server())
      .get('/api/v1/users?search=ana&status=pending&page=2&limit=10')
      .expect(200);

    const [[query, actor]] = usersQuery.list.mock.calls as Array<
      [Record<string, unknown>, TenantActor]
    >;
    expect(query).toEqual(
      expect.objectContaining({
        search: 'ana',
        status: 'pending',
        page: 2,
        limit: 10,
      }),
    );
    expect(actor).toEqual({
      userId: 'admin-a',
      organizationId: ORG_A,
      isSuperAdmin: false,
      permissionNames: new Set(['users.read', 'condominium.view-all']),
      familyId: null,
    });
  });

  it('GET /users con filtros inválidos -> 400 sin llegar al servicio', async () => {
    await request(server()).get('/api/v1/users?status=borrado').expect(400);
    await request(server()).get('/api/v1/users?limit=1000').expect(400);
    await request(server()).get('/api/v1/users?role=no-uuid').expect(400);
    expect(usersQuery.list).not.toHaveBeenCalled();
  });

  it('GET /users/options conserva el listado completo de antes (findAllForActor)', async () => {
    await request(server()).get('/api/v1/users/options').expect(200);
    expect(usersService.findAllForActor).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-a' }),
    );
  });

  it('POST /users/:id/resend-activation usa resendActivationForActor', async () => {
    await request(server())
      .post(`/api/v1/users/${USER_ID}/resend-activation`)
      .expect(200);
    expect(usersService.resendActivationForActor).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ userId: 'admin-a' }),
    );
  });

  it('PATCH, DELETE, disable y enable usan las variantes *ForActor', async () => {
    await request(server())
      .patch(`/api/v1/users/${USER_ID}`)
      .send({ name: 'Nuevo' })
      .expect(200);
    await request(server()).delete(`/api/v1/users/${USER_ID}`).expect(200);
    await request(server())
      .patch(`/api/v1/users/${USER_ID}/disable`)
      .expect(200);
    await request(server())
      .patch(`/api/v1/users/${USER_ID}/enable`)
      .expect(200);
    await request(server()).get(`/api/v1/users/${USER_ID}`).expect(200);

    const actor = expect.objectContaining({
      userId: 'admin-a',
      organizationId: ORG_A,
    }) as TenantActor;
    expect(usersService.updateForActor).toHaveBeenCalledWith(
      USER_ID,
      { name: 'Nuevo' },
      actor,
    );
    for (const method of [
      usersService.removeForActor,
      usersService.disableForActor,
      usersService.enableForActor,
      usersService.findOneForActor,
    ]) {
      expect(method).toHaveBeenCalledWith(USER_ID, actor);
    }
  });

  describe('GET /users/:id/profile-picture', () => {
    it('devuelve los bytes con Content-Type y cabeceras de caché/nosniff, y no revela la clave', async () => {
      const res = await request(server())
        .get(`/api/v1/users/${USER_ID}/profile-picture`)
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toContain('image/png');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.from(res.body as Buffer)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      );
      expect(JSON.stringify(res.headers)).not.toContain('users/k');
      expect(usersService.findProfilePictureKeyForActor).toHaveBeenCalledWith(
        USER_ID,
        expect.objectContaining({ userId: 'admin-a', organizationId: ORG_A }),
      );
      expect(media.readImage).toHaveBeenCalledWith('users/k/profile/p.png');
    });

    it('usuario ajeno / sin foto (el servicio lanza 404) -> 404 sin leer R2', async () => {
      usersService.findProfilePictureKeyForActor.mockRejectedValue(
        new NotFoundException('Usuario no encontrado'),
      );
      await request(server())
        .get(`/api/v1/users/${USER_ID}/profile-picture`)
        .expect(404);
      expect(media.readImage).not.toHaveBeenCalled();
    });

    it('la clave existe pero el objeto no (R2) -> 404', async () => {
      media.readImage.mockResolvedValue(null);
      await request(server())
        .get(`/api/v1/users/${USER_ID}/profile-picture`)
        .expect(404);
    });

    it('id que no es UUID -> 400', async () => {
      await request(server())
        .get('/api/v1/users/x/profile-picture')
        .expect(400);
    });
  });

  it('un :id que no es UUID -> 400 sin llegar al servicio', async () => {
    await request(server()).get('/api/v1/users/no-es-uuid').expect(400);
    expect(usersService.findOneForActor).not.toHaveBeenCalled();
  });

  it('create-by-admin acepta organizationId (UUID) y lo pasa con el actor; uno inválido -> 400', async () => {
    const body = {
      rut: '11222333-4',
      name: 'Pedro',
      email: 'pedro@correo.cl',
      organizationId: ORG_A,
    };
    const created = await request(server())
      .post('/api/v1/users/create-by-admin')
      .send(body)
      .expect(201);
    expect(usersService.createAccountByAdminWithStatus).toHaveBeenCalledWith(
      body,
      expect.objectContaining({ userId: 'admin-a' }),
    );
    expect(
      (created.body as { activationEmailSent: boolean }).activationEmailSent,
    ).toBe(true);

    // Si el correo falla, la cuenta se crea igual y la respuesta lo dice.
    usersService.createAccountByAdminWithStatus.mockResolvedValueOnce({
      user: { id: USER_ID },
      activationEmailSent: false,
    });
    const noMail = await request(server())
      .post('/api/v1/users/create-by-admin')
      .send({ ...body, email: 'otro@correo.cl' })
      .expect(201);
    expect(
      (noMail.body as { activationEmailSent: boolean }).activationEmailSent,
    ).toBe(false);

    await request(server())
      .post('/api/v1/users/create-by-admin')
      .send({ ...body, organizationId: 'org-1' })
      .expect(400);
  });
});

describe('GET /users/:id/profile-picture sin sesión', () => {
  it('401 y no toca el servicio ni R2', async () => {
    const service = { findProfilePictureKeyForActor: jest.fn() };
    const media = { readImage: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: service },
        { provide: UsersQueryService, useValue: { list: jest.fn() } },
        { provide: MediaService, useValue: media },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: () => {
          throw new UnauthorizedException();
        },
      })
      .overrideGuard(AuthorizationGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    try {
      await request(app.getHttpServer() as App)
        .get(`/api/v1/users/${USER_ID}/profile-picture`)
        .expect(401);
      expect(service.findProfilePictureKeyForActor).not.toHaveBeenCalled();
      expect(media.readImage).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
