import {
  ValidationPipe,
  type CanActivate,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { AuditAction, AuditModule } from './entities/audit-log.entity';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const LOG_ID = '11111111-1111-4111-8111-111111111111';

const allow: CanActivate = { canActivate: () => true };

/**
 * `AuditController` por HTTP: validación real (el mismo `ValidationPipe` que
 * `main.ts`), orden de rutas y alcance del lector. El servicio va simulado
 * (su SQL se prueba en `audit.service.spec.ts`).
 */
describe('AuditController (HTTP)', () => {
  let app: INestApplication | undefined;
  let service: Record<
    'findAll' | 'getStats' | 'getPeople' | 'getEntityHistory' | 'findOne',
    jest.Mock
  >;

  async function boot(tenantContext: object | null): Promise<HttpServer> {
    service = {
      findAll: jest.fn().mockResolvedValue({ data: [], meta: {} }),
      getStats: jest.fn().mockResolvedValue({ totalLogs: 0 }),
      getPeople: jest.fn().mockResolvedValue([]),
      getEntityHistory: jest.fn().mockResolvedValue({ data: [], meta: {} }),
      findOne: jest.fn().mockResolvedValue(null),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AuditController],
      providers: [{ provide: AuditService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue(allow)
      .overrideGuard(AuthorizationGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.use(
      (
        req: { tenantContext?: object },
        _res: unknown,
        next: () => void,
      ): void => {
        if (tenantContext) {
          req.tenantContext = tenantContext;
        }
        next();
      },
    );
    await app.init();
    return app.getHttpServer() as HttpServer;
  }

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  describe('GET /audit', () => {
    it('sin parámetros: defaults (kind all, sin lecturas, página 1 de 20) y lector del condominio', async () => {
      const server = await boot({ isSuperAdmin: false, organizationId: ORG });

      await request(server).get('/audit').expect(200);

      expect(service.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'all',
          includeReads: false,
          page: 1,
          limit: 20,
        }),
        { isSuperAdmin: false, organizationId: ORG },
      );
    });

    it('includeReads llega como booleano: "false" es false, "true" es true', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server).get('/audit?includeReads=false').expect(200);
      await request(server).get('/audit?includeReads=true').expect(200);
      await request(server).get('/audit?includeReads=quizas').expect(400);

      const flags = service.findAll.mock.calls.map(
        ([query]: [{ includeReads: boolean }]) => query.includeReads,
      );
      expect(flags).toEqual([false, true]);
    });

    it('acepta todos los filtros y los entrega al servicio', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server)
        .get('/audit')
        .query({
          kind: 'gate',
          module: AuditModule.DIGITAL_CONCIERGE,
          action: AuditAction.CREATE,
          userId: 'user-1',
          organizationId: ORG,
          entityType: 'DoorOpenCommand',
          entityId: 'cmd-1',
          startDate: '2026-12-01T00:00:00.000Z',
          endDate: '2026-12-08T23:59:59.000Z',
          search: 'portón',
          page: '2',
          limit: '50',
        })
        .expect(200);

      expect(service.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'gate',
          organizationId: ORG,
          search: 'portón',
          page: 2,
          limit: 50,
        }),
        expect.anything(),
      );
    });

    it('limit: 200 sí, 201 no (antes el tope era 10000)', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server).get('/audit?limit=200').expect(200);
      await request(server).get('/audit?limit=201').expect(400);
      await request(server).get('/audit?limit=10000').expect(400);
    });

    it('rechaza kind inexistente, búsqueda larga y condominio no UUID', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server).get('/audit?kind=otro').expect(400);
      await request(server)
        .get(`/audit?search=${'a'.repeat(101)}`)
        .expect(400);
      await request(server).get('/audit?organizationId=abc').expect(400);
      expect(service.findAll).not.toHaveBeenCalled();
    });

    it('sin tenantContext el lector es fail-closed (ni super-admin ni condominio)', async () => {
      const server = await boot(null);

      await request(server).get('/audit').expect(200);

      expect(service.findAll).toHaveBeenCalledWith(expect.anything(), {
        isSuperAdmin: false,
        organizationId: null,
      });
    });
  });

  describe('GET /audit/stats', () => {
    it('recibe los MISMOS filtros que la lista, sin page/limit', async () => {
      const server = await boot({ isSuperAdmin: false, organizationId: ORG });

      await request(server)
        .get('/audit/stats')
        .query({
          kind: 'changes',
          includeReads: 'true',
          userId: 'user-1',
          module: AuditModule.CAMERAS,
          startDate: '2026-12-08T00:00:00.000Z',
          endDate: '2026-12-08T23:59:59.000Z',
        })
        .expect(200);

      expect(service.getStats).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'changes',
          includeReads: true,
          userId: 'user-1',
          module: AuditModule.CAMERAS,
        }),
        { isSuperAdmin: false, organizationId: ORG },
      );
    });

    it('sin parámetros: lo que usa la portada de Configuración (rango de hoy) y el default sin lecturas', async () => {
      const server = await boot({ isSuperAdmin: false, organizationId: ORG });

      await request(server)
        .get('/audit/stats')
        .query({
          startDate: '2026-12-08T03:00:00.000Z',
          endDate: '2026-12-09T02:59:59.999Z',
        })
        .expect(200);

      expect(service.getStats).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'all', includeReads: false }),
        expect.anything(),
      );
    });

    it('page y limit no existen en las estadísticas (400)', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server).get('/audit/stats?page=1').expect(400);
      await request(server).get('/audit/stats?limit=10').expect(400);
    });
  });

  describe('rutas', () => {
    it('people, stats y catalog se resuelven ANTES de :id', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server)
        .get('/audit/people?startDate=2026-12-08T00:00:00.000Z')
        .expect(200);
      const catalog = await request(server).get('/audit/catalog').expect(200);

      expect(service.getPeople).toHaveBeenCalledWith(
        { startDate: '2026-12-08T00:00:00.000Z' },
        { isSuperAdmin: true, organizationId: null },
      );
      expect(service.findOne).not.toHaveBeenCalled();
      const body = catalog.body as {
        actions: { action: string; emitted: boolean }[];
        modules: { module: string; emitted: boolean }[];
        kinds: string[];
      };
      expect(body.kinds).toEqual([
        'all',
        'changes',
        'gate',
        'sessions',
        'privacy',
      ]);
      expect(
        body.actions.find((entry) => entry.action === 'VEHICLE_REGISTER'),
      ).toEqual({ action: 'VEHICLE_REGISTER', emitted: false });
      expect(
        body.modules.find((entry) => entry.module === 'MEDIAMTX')?.emitted,
      ).toBe(false);
    });

    it('GET /audit/people acepta solo rango y condominio', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server).get('/audit/people?kind=gate').expect(400);
    });

    it('GET /audit/:id exige un UUID (400 en vez de un error de la BD)', async () => {
      const server = await boot({ isSuperAdmin: true, organizationId: null });

      await request(server).get('/audit/no-es-uuid').expect(400);
      await request(server).get(`/audit/${LOG_ID}`).expect(200);

      expect(service.findOne).toHaveBeenCalledTimes(1);
      expect(service.findOne).toHaveBeenCalledWith(LOG_ID, {
        isSuperAdmin: true,
        organizationId: null,
      });
    });

    it('historial de una entidad: pagina y topa en 100', async () => {
      const server = await boot({ isSuperAdmin: false, organizationId: ORG });

      await request(server)
        .get('/audit/entity/Camera/cam-1?page=2&limit=100')
        .expect(200);
      await request(server)
        .get('/audit/entity/Camera/cam-1?limit=101')
        .expect(400);

      expect(service.getEntityHistory).toHaveBeenCalledTimes(1);
      expect(service.getEntityHistory).toHaveBeenCalledWith(
        'Camera',
        'cam-1',
        { isSuperAdmin: false, organizationId: ORG },
        { page: 2, limit: 100 },
      );
    });
  });

  it('todas las rutas exigen audit.read', () => {
    const handlers = [
      'findAll',
      'getStats',
      'getPeople',
      'getCatalog',
      'getEntityHistory',
      'findOne',
    ] as const;
    for (const name of handlers) {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          Reflect.get(AuditController.prototype, name) as object,
        ),
      ).toEqual(['audit.read']);
    }
  });
});
