import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AnomaliesService } from '../anomalies/anomalies.service';
import { VisionAnalysisService } from '../anomalies/services/vision-analysis.service';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import {
  ServiceApiKeyGuard,
  type ServiceKeyRequest,
} from '../auth/guards/service-api-key.guard';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { VigiliaThrottlerGuard } from '../common/rate-limit/vigilia-throttler.guard';
import { TenantInterceptor } from '../common/tenant/tenant.interceptor';
import { PLATFORM_SUPER_ADMIN_ROLE } from '../common/tenant/tenant-context.types';
import { Camera } from '../cameras/entities/camera.entity';
import { NotificationsGateway } from '../notifications/notifications.gateway';
import {
  createCamerasRepositoryDouble,
  createPassagesRepositoryDouble,
} from '../test-utils/pedestrian-passages.doubles';
import { User } from '../users/entities/user.entity';
import { PedestrianPassage } from './entities/pedestrian-passage.entity';
import { PedestrianPassagesController } from './pedestrian-passages.controller';
import { PedestrianPassagesService } from './pedestrian-passages.service';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PASSAGE_A = 'dddddddd-0000-4000-8000-00000000000a';
const PASSAGE_B = 'dddddddd-0000-4000-8000-00000000000b';
const SNAPSHOT = '/9j/AAAA';
const JPEG = '/9j/AAAA';

function user(id: string, permissions: string[], role = 'Rol de prueba') {
  return {
    id,
    roles: [{ name: role, permissions: permissions.map((name) => ({ name })) }],
    family: null,
  };
}

const USERS: Record<string, ReturnType<typeof user>> = {
  'conserje-a': user('conserje-a', ['detections.read', 'condominium.view-all']),
  'conserje-b': user('conserje-b', ['detections.read', 'condominium.view-all']),
  'residente-a': user('residente-a', ['detections.read']),
  'sin-permiso-a': user('sin-permiso-a', [
    'visits.read',
    'condominium.view-all',
  ]),
  'super-admin': user(
    'super-admin',
    ['detections.read', 'condominium.view-all'],
    PLATFORM_SUPER_ADMIN_ROLE,
  ),
};

const MEMBERSHIPS: Record<string, string> = {
  'conserje-a': ORG_A,
  'residente-a': ORG_A,
  'sin-permiso-a': ORG_A,
  'conserje-b': ORG_B,
};

function seedPassages(): PedestrianPassage[] {
  return [
    {
      id: PASSAGE_A,
      organizationId: ORG_A,
      cameraId: CAM_A,
      direction: 'entry',
      crossedAt: new Date('2026-12-04T10:00:00.000Z'),
      trackId: 1,
      confidence: 0.9,
      snapshotJpegB64: SNAPSHOT,
      createdAt: new Date('2026-12-04T10:00:01.000Z'),
    },
    {
      id: PASSAGE_B,
      organizationId: ORG_B,
      cameraId: CAM_B,
      direction: 'exit',
      crossedAt: new Date('2026-12-04T11:00:00.000Z'),
      trackId: 2,
      confidence: 0.8,
      snapshotJpegB64: SNAPSHOT,
      createdAt: new Date('2026-12-04T11:00:01.000Z'),
    },
  ];
}

/**
 * Doble del guard de API key: pone `req.serviceKey` desde los headers de
 * prueba (`x-test-org`, `x-test-key`). El guard real se prueba en
 * `service-api-key.guard.spec.ts`.
 */
@Injectable()
class FakeServiceKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<Request & ServiceKeyRequest>();
    const organizationId = req.headers['x-test-org'];
    if (typeof organizationId !== 'string') return false; // 403
    const keyId = req.headers['x-test-key'];
    req.serviceKey = {
      keyId: typeof keyId === 'string' ? keyId : 'key-1',
      organizationId,
      ownerUserId: 'owner',
    };
    return true;
  }
}

/**
 * HTTP con la app real del módulo: controller + servicio reales, guards de
 * sesión REALES (`AuthGuard` + `AuthorizationGuard`), `TenantInterceptor` real,
 * el `ValidationPipe` de main.ts y repositorios en memoria. `withThrottler`
 * monta además el `VigiliaThrottlerGuard` REAL (si no, se anula).
 */
async function buildApp(options: { withThrottler: boolean }) {
  const passages = createPassagesRepositoryDouble(seedPassages());
  const cameras = createCamerasRepositoryDouble([
    {
      id: CAM_A,
      name: 'Acceso HD',
      mountPath: 'acceso-hd',
      organizationId: ORG_A,
    },
    {
      id: CAM_B,
      name: 'Portón B',
      mountPath: 'porton-b',
      organizationId: ORG_B,
    },
  ]);
  const dataSource = {
    query: jest.fn((sql: string, params: string[]) => {
      const organizationId = MEMBERSHIPS[params[0]];
      return Promise.resolve(
        sql.includes('FROM member') && organizationId
          ? [{ organizationId }]
          : [],
      );
    }),
  } as unknown as DataSource;

  // Servicios del canal de anomalías registrados en el contenedor: si la
  // ingesta los usara, estos espías lo delatarían.
  const visionAnalysis = { analyzeAnomaly: jest.fn(), isAvailable: jest.fn() };
  const gateway = {
    sendToOrganizationSecurity: jest.fn(),
    sendToUser: jest.fn(),
    sendToRoom: jest.fn(),
  };
  const anomalies = { createAnomaly: jest.fn() };

  const builder = Test.createTestingModule({
    imports: options.withThrottler
      ? [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)]
      : [],
    controllers: [PedestrianPassagesController],
    providers: [
      AuthGuard,
      AuthorizationGuard,
      PedestrianPassagesService,
      { provide: getRepositoryToken(PedestrianPassage), useValue: passages },
      { provide: getRepositoryToken(Camera), useValue: cameras },
      { provide: VisionAnalysisService, useValue: visionAnalysis },
      { provide: NotificationsGateway, useValue: gateway },
      { provide: AnomaliesService, useValue: anomalies },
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
              return Promise.resolve(match ? { user: { id: match[1] } } : null);
            },
          },
        },
      },
    ],
  })
    .overrideGuard(ServiceApiKeyGuard)
    .useClass(FakeServiceKeyGuard);
  if (!options.withThrottler) {
    builder
      .overrideGuard(VigiliaThrottlerGuard)
      .useValue({ canActivate: () => true });
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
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
  return { app, passages, cameras, visionAnalysis, gateway, anomalies };
}

describe('Bitácora peatonal por HTTP (guards reales, ValidationPipe de main.ts)', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  let app: INestApplication;

  beforeEach(async () => {
    ctx = await buildApp({ withThrottler: false });
    app = ctx.app;
  });

  afterEach(async () => {
    await app?.close();
  });

  function server(): HttpServer {
    return app.getHttpServer() as HttpServer;
  }

  function get(path: string, userId?: string) {
    const req = request(server()).get(`/api/v1/pedestrian-passages${path}`);
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  }

  function post(body: unknown, org: string | null = ORG_A) {
    const req = request(server()).post('/api/v1/pedestrian-passages');
    return (org ? req.set('x-test-org', org) : req).send(body as object);
  }

  const crossedAt = () => Date.now() - 1_000;
  const ingestBody = (overrides: Record<string, unknown> = {}) => ({
    cameraId: CAM_A,
    direction: 'entry',
    crossedAt: crossedAt(),
    trackId: 12,
    confidence: 0.87,
    snapshot_jpeg_b64: JPEG,
    ...overrides,
  });

  describe('POST /pedestrian-passages (API key de servicio)', () => {
    it('201 { id } y guarda el paso', async () => {
      const response = await post(ingestBody()).expect(201);

      expect(Object.keys(response.body as object)).toEqual(['id']);
      expect(ctx.passages.rows).toHaveLength(3);
      expect(ctx.passages.rows[2]).toMatchObject({
        id: (response.body as { id: string }).id,
        organizationId: ORG_A,
        cameraId: CAM_A,
        direction: 'entry',
        trackId: 12,
      });
    });

    it('por mountPath: guarda el id real de la cámara', async () => {
      await post(ingestBody({ cameraId: 'acceso-hd_guardia' })).expect(201);

      expect(ctx.passages.rows[2]).toMatchObject({ cameraId: CAM_A });
    });

    it('cámara de OTRO condominio: 403 y no se guarda nada', async () => {
      await post(ingestBody({ cameraId: CAM_B })).expect(403);

      expect(ctx.passages.rows).toHaveLength(2);
      expect(ctx.passages.save).not.toHaveBeenCalled();
    });

    it.each([
      ['clave desconocida', { meta: { x: 1 } }],
      ['dirección inválida', { direction: 'both' }],
      [
        'crossedAt de hace una semana',
        { crossedAt: Date.now() - 7 * 86_400_000 },
      ],
      ['crossedAt en el futuro', { crossedAt: Date.now() + 3_600_000 }],
      ['confidence fuera de rango', { confidence: 2 }],
      [
        'snapshot que no es JPEG base64',
        { snapshot_jpeg_b64: 'data:image/jpeg;base64,/9j/AAAA' },
      ],
    ])('%s: 400 y no se guarda nada', async (_name, overrides) => {
      await post(ingestBody(overrides)).expect(400);

      expect(ctx.passages.save).not.toHaveBeenCalled();
    });

    it('sin cameraId / direction / crossedAt: 400', async () => {
      for (const key of ['cameraId', 'direction', 'crossedAt']) {
        const body: Record<string, unknown> = ingestBody();
        delete body[key];
        await post(body).expect(400);
      }
    });

    it('sin API key (el guard rechaza): no se guarda nada', async () => {
      await post(ingestBody(), null).expect(403);

      expect(ctx.passages.save).not.toHaveBeenCalled();
    });

    it('SIN IA, SIN WebSocket, SIN notificaciones: ninguna dependencia del canal de anomalías se invoca', async () => {
      await post(ingestBody()).expect(201);
      await post(ingestBody({ direction: 'exit' })).expect(201);

      expect(ctx.visionAnalysis.analyzeAnomaly).not.toHaveBeenCalled();
      expect(ctx.visionAnalysis.isAvailable).not.toHaveBeenCalled();
      expect(ctx.gateway.sendToOrganizationSecurity).not.toHaveBeenCalled();
      expect(ctx.gateway.sendToUser).not.toHaveBeenCalled();
      expect(ctx.gateway.sendToRoom).not.toHaveBeenCalled();
      expect(ctx.anomalies.createAnomaly).not.toHaveBeenCalled();
    });
  });

  describe('GET (sesión humana, detections.read, alcance por condominio)', () => {
    it('lista: items sin foto del condominio del conserje', async () => {
      const response = await get('', 'conserje-a').expect(200);

      expect(response.body).toEqual({
        items: [
          {
            id: PASSAGE_A,
            cameraId: CAM_A,
            cameraName: 'Acceso HD',
            direction: 'entry',
            crossedAt: '2026-12-04T10:00:00.000Z',
          },
        ],
        total: 1,
      });
      expect(JSON.stringify(response.body)).not.toContain(SNAPSHOT);
    });

    it('lista con filtros y paginación por query', async () => {
      const response = await get(
        `?cameraId=${CAM_A}&direction=entry&from=${encodeURIComponent('2026-12-04T00:00:00.000Z')}&to=${encodeURIComponent('2026-12-05T00:00:00.000Z')}&limit=10&offset=0`,
        'conserje-a',
      ).expect(200);

      expect((response.body as { total: number }).total).toBe(1);
      expect(
        (response.body as { items: Array<{ direction: string }> }).items[0]
          .direction,
      ).toBe('entry');
    });

    it.each([
      ['limit=0', '?limit=0'],
      ['limit=101', '?limit=101'],
      ['offset=-1', '?offset=-1'],
      ['direction=both', '?direction=both'],
      ['cameraId no UUID', '?cameraId=acceso-hd'],
      ['from no ISO', '?from=ayer'],
      ['from solo fecha', '?from=2026-12-04'],
      [
        'to con día imposible',
        `?to=${encodeURIComponent('2026-02-31T00:00:00Z')}`,
      ],
      ['clave desconocida', '?foo=1'],
    ])('lista: %s -> 400', async (_name, query) => {
      await get(query, 'conserje-a').expect(400);
    });

    it('lista: from posterior a to -> 400', async () => {
      await get(
        `?from=${encodeURIComponent('2026-12-05T00:00:00Z')}&to=${encodeURIComponent('2026-12-04T00:00:00Z')}`,
        'conserje-a',
      ).expect(400);
    });

    it('un residente (sin condominium.view-all): lista vacía, ceros y 404 en el detalle', async () => {
      await get('', 'residente-a').expect(200, { items: [], total: 0 });
      await get(
        `/stats?from=${encodeURIComponent('2026-12-04T00:00:00Z')}&to=${encodeURIComponent('2026-12-05T00:00:00Z')}`,
        'residente-a',
      ).expect(200, { entries: 0, exits: 0 });
      await get(`/${PASSAGE_A}`, 'residente-a').expect(404);
    });

    it('sin detections.read: 403 en las tres rutas', async () => {
      await get('', 'sin-permiso-a').expect(403);
      await get(
        `/stats?from=${encodeURIComponent('2026-12-04T00:00:00Z')}&to=${encodeURIComponent('2026-12-05T00:00:00Z')}`,
        'sin-permiso-a',
      ).expect(403);
      await get(`/${PASSAGE_A}`, 'sin-permiso-a').expect(403);
    });

    it('sin sesión: 401 en las tres rutas', async () => {
      await get('').expect(401);
      await get('/stats?from=a&to=b').expect(401);
      await get(`/${PASSAGE_A}`).expect(401);
    });

    it('el condominio B no ve los pasos de A (lista y detalle)', async () => {
      const response = await get('', 'conserje-b').expect(200);

      expect(
        (response.body as { items: Array<{ id: string }> }).items.map(
          (item) => item.id,
        ),
      ).toEqual([PASSAGE_B]);
      await get(`/${PASSAGE_A}`, 'conserje-b').expect(404);
    });

    it('el super-admin ve los de todos', async () => {
      const response = await get('', 'super-admin').expect(200);

      expect((response.body as { total: number }).total).toBe(2);
    });
  });

  describe('GET /pedestrian-passages/:id y orden de rutas', () => {
    it('detalle: el item más snapshotJpegB64', async () => {
      const response = await get(`/${PASSAGE_A}`, 'conserje-a').expect(200);

      expect(response.body).toEqual({
        id: PASSAGE_A,
        cameraId: CAM_A,
        cameraName: 'Acceso HD',
        direction: 'entry',
        crossedAt: '2026-12-04T10:00:00.000Z',
        snapshotJpegB64: SNAPSHOT,
      });
    });

    it('un id que no es UUID: 400 (ParseUUIDPipe)', async () => {
      await get('/no-es-uuid', 'conserje-a').expect(400);
    });

    it('un id inexistente: 404', async () => {
      await get('/dddddddd-0000-4000-8000-0000000000ff', 'conserje-a').expect(
        404,
      );
    });

    it('stats se enruta ANTES que :id (no se lee "stats" como un id)', async () => {
      const response = await get(
        `/stats?from=${encodeURIComponent('2026-12-04T00:00:00.000Z')}&to=${encodeURIComponent('2026-12-05T00:00:00.000Z')}`,
        'conserje-a',
      ).expect(200);

      expect(response.body).toEqual({ entries: 1, exits: 0 });
    });

    it('stats con cameraId; sin from/to o from > to: 400', async () => {
      const range = `from=${encodeURIComponent('2026-12-04T00:00:00.000Z')}&to=${encodeURIComponent('2026-12-05T00:00:00.000Z')}`;

      await get(`/stats?${range}&cameraId=${CAM_A}`, 'conserje-a').expect(200, {
        entries: 1,
        exits: 0,
      });
      await get(`/stats?${range}&cameraId=${CAM_B}`, 'conserje-a').expect(200, {
        entries: 0,
        exits: 0,
      });
      await get('/stats', 'conserje-a').expect(400);
      await get(
        `/stats?from=${encodeURIComponent('2026-12-04T00:00:00.000Z')}`,
        'conserje-a',
      ).expect(400);
      await get(
        `/stats?from=${encodeURIComponent('2026-12-06T00:00:00.000Z')}&to=${encodeURIComponent('2026-12-05T00:00:00.000Z')}`,
        'conserje-a',
      ).expect(400);
    });
  });
});

describe('Rate limit de POST /pedestrian-passages (VigiliaThrottlerGuard real)', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    ctx = await buildApp({ withThrottler: true });
  });

  afterEach(async () => {
    await ctx.app.close();
  });

  function post(key: string) {
    return request(ctx.app.getHttpServer() as HttpServer)
      .post('/api/v1/pedestrian-passages')
      .set('x-test-org', ORG_A)
      .set('x-test-key', key)
      .send({
        cameraId: CAM_A,
        direction: 'entry',
        crossedAt: Date.now() - 1_000,
      });
  }

  it('60 pasos por minuto por API key: el 61 recibe 429 y no se guarda', async () => {
    for (let i = 0; i < 60; i += 1) {
      await post('key-ruidosa').expect(201);
    }
    const saved = ctx.passages.rows.length;

    await post('key-ruidosa').expect(429);

    expect(ctx.passages.rows).toHaveLength(saved);
  });

  it('el contador es POR key: otra key (otro condominio) no se ve afectada', async () => {
    for (let i = 0; i < 60; i += 1) {
      await post('key-ruidosa').expect(201);
    }
    await post('key-ruidosa').expect(429);

    await post('key-tranquila').expect(201);
  });
});
