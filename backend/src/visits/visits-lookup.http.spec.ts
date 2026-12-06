import {
  NotFoundException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { TenantInterceptor } from '../common/tenant/tenant.interceptor';
import { User } from '../users/entities/user.entity';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import { VisitRecentChecksService } from './visit-recent-checks.service';
import { VisitsController } from './visits.controller';
import { VisitsService } from './visits.service';

const ORG = '11111111-1111-4111-8111-111111111111';

function user(id: string, permissions: string[]) {
  return {
    id,
    roles: [
      {
        name: 'Rol de prueba',
        permissions: permissions.map((name) => ({ name })),
      },
    ],
    family: null,
  };
}

const USERS: Record<string, ReturnType<typeof user>> = {
  conserje: user('conserje', ['visits.validate-qr', 'condominium.view-all']),
  'conserje-2': user('conserje-2', ['visits.validate-qr']),
  // Tiene visits.read (puede ver visitas) pero NO validate-qr.
  residente: user('residente', ['visits.read']),
};

/**
 * `POST /visits/lookup`, `GET /visits/my-recent-checks` y `GET /visits/qr/:qrCode`
 * por HTTP con los guards REALES (autenticación, permisos) y el throttler real;
 * los servicios van simulados (su lógica tiene sus propias pruebas).
 */
describe('Visitas: lookup por código y últimos registros (HTTP, guards reales)', () => {
  let app: INestApplication | undefined;
  let findByQRCodeForActor: jest.Mock;
  let validateAccessForActor: jest.Mock;
  let listForActor: jest.Mock;

  beforeEach(async () => {
    findByQRCodeForActor = jest.fn().mockResolvedValue({
      id: 'visit-1',
      visitorName: 'Juan Pérez',
      qrCode: null,
      shortCode: null,
    });
    validateAccessForActor = jest
      .fn()
      .mockResolvedValue({ valid: false, message: 'Código QR no válido' });
    listForActor = jest.fn().mockResolvedValue({ items: [] });
    const dataSource = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('FROM member') ? [{ organizationId: ORG }] : [],
        ),
      ),
    } as unknown as DataSource;

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [VisitsController],
      providers: [
        AuthGuard,
        AuthorizationGuard,
        {
          provide: VisitsService,
          useValue: { findByQRCodeForActor, validateAccessForActor },
        },
        { provide: VisitRecentChecksService, useValue: { listForActor } },
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: ({ where }: { where: { id: string } }) =>
              Promise.resolve(USERS[where.id] ?? null),
          },
        },
        {
          provide: BetterAuthService,
          useValue: {
            api: {
              getSession: ({ headers }: { headers: Headers }) => {
                const match = /session=([\w-]+)/.exec(
                  headers.get('cookie') ?? '',
                );
                return Promise.resolve(
                  match ? { user: { id: match[1] } } : null,
                );
              },
            },
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalInterceptors(new TenantInterceptor(dataSource));
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  function server(): HttpServer {
    if (!app) throw new Error('La app de prueba no se inició');
    return app.getHttpServer() as HttpServer;
  }

  function lookup(userId: string | undefined, body: unknown) {
    const req = request(server())
      .post('/api/v1/visits/lookup')
      .send(body as object);
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  }

  describe('POST /visits/lookup', () => {
    it('sin sesión -> 401', async () => {
      await lookup(undefined, { code: 'K7M2X9PQ' }).expect(401);
      expect(findByQRCodeForActor).not.toHaveBeenCalled();
    });

    it('sin visits.validate-qr (aunque tenga visits.read) -> 403', async () => {
      await lookup('residente', { code: 'K7M2X9PQ' }).expect(403);
      expect(findByQRCodeForActor).not.toHaveBeenCalled();
    });

    it.each([
      ['código corto', 'K7M2X9PQ'],
      ['código corto con guion', 'K7M2-X9PQ'],
      ['código corto en minúsculas con espacio', 'k7m2 x9pq'],
      ['QR largo', 'a1b2c3d4e5f60718293a4b5c6d7e8f9'],
    ])(
      '%s -> 200 con la visita presentada, pasando el código y el actor',
      async (_label, code) => {
        const response = await lookup('conserje', { code }).expect(200);

        expect(response.body).toEqual({
          id: 'visit-1',
          visitorName: 'Juan Pérez',
          qrCode: null,
          shortCode: null,
        });
        expect(findByQRCodeForActor).toHaveBeenCalledWith(
          code,
          expect.objectContaining({
            userId: 'conserje',
            organizationId: ORG,
          }),
        );
      },
    );

    it('código inexistente -> 404 con el mensaje del servicio', async () => {
      findByQRCodeForActor.mockRejectedValue(
        new NotFoundException(
          'Visita no encontrada con el código proporcionado',
        ),
      );

      const response = await lookup('conserje', { code: 'ZZZZZZZZ' }).expect(
        404,
      );

      expect(response.body).toMatchObject({
        message: 'Visita no encontrada con el código proporcionado',
      });
    });

    it.each([
      ['ausente', {}],
      ['vacío', { code: '' }],
      ['corto (5)', { code: 'ABCDE' }],
      ['largo (65)', { code: 'A'.repeat(65) }],
      ['símbolos', { code: 'K7M2%X9PQ' }],
      ['número', { code: 12345678 }],
      ['campo extra', { code: 'K7M2X9PQ', otro: 'x' }],
    ])(
      'formato inválido (%s) -> 400 sin tocar el servicio',
      async (_label, body) => {
        await lookup('conserje', body).expect(400);
        expect(findByQRCodeForActor).not.toHaveBeenCalled();
      },
    );

    it('límite por usuario: la petición 61 en un minuto -> 429; otro usuario no se ve afectado', async () => {
      for (let i = 0; i < 60; i += 1) {
        await lookup('conserje', { code: 'K7M2X9PQ' }).expect(200);
      }

      await lookup('conserje', { code: 'K7M2X9PQ' }).expect(429);
      await lookup('conserje-2', { code: 'K7M2X9PQ' }).expect(200);
    });
  });

  describe('GET /visits/qr/:qrCode', () => {
    it('sigue exigiendo visits.read (no validate-qr)', async () => {
      await request(server())
        .get('/api/v1/visits/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90')
        .set('Cookie', 'session=conserje-2')
        .expect(403);
      await request(server())
        .get('/api/v1/visits/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90')
        .set('Cookie', 'session=residente')
        .expect(200);
    });

    it('comparte el límite visits-lookup: la petición 61 -> 429', async () => {
      for (let i = 0; i < 60; i += 1) {
        await request(server())
          .get('/api/v1/visits/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90')
          .set('Cookie', 'session=residente')
          .expect(200);
      }

      await request(server())
        .get('/api/v1/visits/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90')
        .set('Cookie', 'session=residente')
        .expect(429);
    });

    it.each(['K7M2X9PQ', 'K7M2-X9PQ', 'k7m2x9pq', 'k7m2%20x9pq'])(
      'el código corto (%s) no viaja en la URL -> 400 sin tocar el servicio',
      async (code) => {
        await request(server())
          .get(`/api/v1/visits/qr/${code}`)
          .set('Cookie', 'session=residente')
          .expect(400);
        expect(findByQRCodeForActor).not.toHaveBeenCalled();
      },
    );
  });

  describe('POST /visits/validate', () => {
    function validate(userId: string, body: unknown) {
      return request(server())
        .post('/api/v1/visits/validate')
        .set('Cookie', `session=${userId}`)
        .send(body as object);
    }

    it('sin visits.validate-qr -> 403', async () => {
      await validate('residente', {
        identifier: 'K7M2X9PQ',
        type: 'qr',
      }).expect(403);
      expect(validateAccessForActor).not.toHaveBeenCalled();
    });

    it('con el código corto -> 200 y pasa el identificador al servicio', async () => {
      await validate('conserje', {
        identifier: 'K7M2-X9PQ',
        type: 'qr',
      }).expect(200);
      expect(validateAccessForActor).toHaveBeenCalledWith(
        'K7M2-X9PQ',
        'qr',
        expect.objectContaining({ userId: 'conserje' }),
      );
    });

    it.each([
      ['demasiado largo (65)', { identifier: 'A'.repeat(65), type: 'qr' }],
      ['símbolos', { identifier: 'K7M2%X9PQ', type: 'qr' }],
      ['vacío', { identifier: '', type: 'qr' }],
      ['tipo inválido', { identifier: 'K7M2X9PQ', type: 'otro' }],
    ])(
      'formato inválido (%s) -> 400 sin tocar el servicio',
      async (_l, body) => {
        await validate('conserje', body).expect(400);
        expect(validateAccessForActor).not.toHaveBeenCalled();
      },
    );

    it('comparte el límite visits-lookup: la petición 61 -> 429; otro usuario no se ve afectado', async () => {
      for (let i = 0; i < 60; i += 1) {
        await validate('conserje', {
          identifier: 'K7M2X9PQ',
          type: 'qr',
        }).expect(200);
      }

      await validate('conserje', { identifier: 'K7M2X9PQ', type: 'qr' }).expect(
        429,
      );
      await validate('conserje-2', {
        identifier: 'K7M2X9PQ',
        type: 'qr',
      }).expect(200);
    });

    it('no captura el cuerpo en la auditoría (el identificador es una credencial)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        VisitsController.prototype,
        'validateAccess',
      )?.value as object;
      const options = Reflect.getMetadata(AUDITABLE_KEY, handler) as {
        captureRequest?: boolean;
      };

      expect(options.captureRequest).not.toBe(true);
    });
  });

  describe('GET /visits/my-recent-checks', () => {
    it('sin sesión -> 401', async () => {
      await request(server())
        .get('/api/v1/visits/my-recent-checks')
        .expect(401);
    });

    it('sin visits.validate-qr -> 403', async () => {
      await request(server())
        .get('/api/v1/visits/my-recent-checks')
        .set('Cookie', 'session=residente')
        .expect(403);
      expect(listForActor).not.toHaveBeenCalled();
    });

    it('con visits.validate-qr -> 200 { items } del propio actor (no se confunde con :id)', async () => {
      listForActor.mockResolvedValue({
        items: [
          {
            id: 'l1',
            visitId: 'v1',
            visitorName: 'Juan Pérez',
            kind: 'check-in',
            at: '2026-12-05T10:00:00.000Z',
          },
        ],
      });

      const response = await request(server())
        .get('/api/v1/visits/my-recent-checks')
        .set('Cookie', 'session=conserje')
        .expect(200);

      expect(response.body).toEqual({
        items: [
          {
            id: 'l1',
            visitId: 'v1',
            visitorName: 'Juan Pérez',
            kind: 'check-in',
            at: '2026-12-05T10:00:00.000Z',
          },
        ],
      });
      expect(listForActor).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'conserje', organizationId: ORG }),
      );
    });
  });
});
