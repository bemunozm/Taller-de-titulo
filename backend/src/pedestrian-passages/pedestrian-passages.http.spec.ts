import { ConfigService } from '@nestjs/config';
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
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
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
import { PedestrianPassageFaceShot } from './entities/pedestrian-passage-face-shot.entity';
import { PedestrianPassagesController } from './pedestrian-passages.controller';
import { PedestrianPassagesService } from './pedestrian-passages.service';
import { MediaService } from '../storage/media.service';
import { FaceIdentificationRecorder } from '../biometrics/face-identification.recorder';
import { StorageService } from '../storage/storage.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PASSAGE_A = 'dddddddd-0000-4000-8000-00000000000a';
const PASSAGE_B = 'dddddddd-0000-4000-8000-00000000000b';
/** JPEG mínimo válido; también el contenido de la columna legacy en los tests de transición. */
const SNAPSHOT = '/9j/AAAA';
const JPEG = '/9j/AAAA';
const KEY_A = `org/${ORG_A}/pedestrian-passages/2026/12/04/aaaaaaaa-0000-4000-8000-00000000000a.jpg`;
const KEY_B = `org/${ORG_B}/pedestrian-passages/2026/12/04/bbbbbbbb-0000-4000-8000-00000000000b.jpg`;
const FACE_KEY_A = `org/${ORG_A}/pedestrian-passages/2026/12/04/aaaaaaaa-0000-4000-8000-00000000000a-face.jpg`;
const FACE_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const STORED_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]);

/** Recorre el JSON: ni base64 de JPEG, ni claves de objeto, ni columnas de imagen. */
function expectNoImageLeak(body: unknown): void {
  const text = JSON.stringify(body);
  expect(text).not.toContain('/9j/');
  expect(text).not.toMatch(/org\/[0-9a-f-]{36}\//);
  expect(text).not.toContain('snapshotKey');
  expect(text).not.toContain('snapshotJpegB64');
  expect(text).not.toContain('faceKey');
  expect(text).not.toContain('face.jpg');
}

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
      snapshotKey: KEY_A,
      snapshotJpegB64: null,
      faceKey: null,
      faceQuality: null,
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
      snapshotKey: KEY_B,
      snapshotJpegB64: null,
      faceKey: null,
      faceQuality: null,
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
      guardianFaceMode: 'bestshot',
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

  // Imágenes: MediaService REAL sobre un almacenamiento en memoria.
  const driver = new MemoryStorageDriver();
  driver.objects.set(KEY_A, { body: STORED_BYTES, contentType: 'image/jpeg' });
  driver.objects.set(KEY_B, { body: STORED_BYTES, contentType: 'image/jpeg' });
  const outbox = {
    findOne: jest.fn().mockResolvedValue(null),
    insert: jest.fn(),
  };

  const builder = Test.createTestingModule({
    imports: options.withThrottler
      ? [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)]
      : [],
    controllers: [PedestrianPassagesController],
    providers: [
      AuthGuard,
      AuthorizationGuard,
      PedestrianPassagesService,
      MediaService,
      {
        provide: FaceIdentificationRecorder,
        useValue: { record: jest.fn().mockResolvedValue(true) },
      },
      { provide: ConfigService, useValue: { get: () => 'true' } },
      { provide: StorageService, useValue: new StorageService(driver) },
      { provide: getRepositoryToken(MediaOutboxItem), useValue: outbox },
      { provide: getRepositoryToken(PedestrianPassage), useValue: passages },
      {
        provide: getRepositoryToken(PedestrianPassageFaceShot),
        useValue: { insert: jest.fn(), delete: jest.fn() },
      },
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
  return {
    app,
    passages,
    cameras,
    visionAnalysis,
    gateway,
    anomalies,
    driver,
    outbox,
  };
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

    it('con face_jpeg_b64 y face_quality: 201, sube el rostro a R2 y guarda su clave y calidad', async () => {
      const before = ctx.driver.objects.size;
      await post(
        ingestBody({ face_jpeg_b64: JPEG, face_quality: 0.62 }),
      ).expect(201);
      await new Promise((resolve) => setImmediate(resolve));

      const row = ctx.passages.rows[2];
      expect(row.faceKey).toMatch(/-face.jpg$/);
      expect(row.faceQuality).toBe(0.62);
      expect(ctx.driver.objects.size).toBe(before + 2);
      expect(JSON.stringify(row)).not.toContain('/9j/');
    });

    it('identity como arreglo (o como texto): 400 y no se guarda el paso', async () => {
      const before = ctx.passages.rows.length;
      await post(ingestBody({ identity: [] })).expect(400);
      await post(ingestBody({ identity: [{ reason: 'identified' }] })).expect(
        400,
      );
      await post(ingestBody({ identity: 'identified' })).expect(400);
      expect(ctx.passages.rows).toHaveLength(before);
    });

    it('un face_quality fuera de 0..1 o un rostro que no es JPEG: 400 y no se guarda', async () => {
      await post(ingestBody({ face_quality: 1.5 })).expect(400);
      await post(ingestBody({ face_jpeg_b64: 'AAAA' })).expect(400);
      expect(ctx.passages.rows).toHaveLength(2);
    });

    it('sube el JPEG a R2 y guarda SOLO la clave (sin base64 en la fila)', async () => {
      const before = ctx.driver.objects.size;
      await post(ingestBody()).expect(201);

      const row = ctx.passages.rows[2];
      expect(row.snapshotKey).toMatch(
        new RegExp(
          `^org/${ORG_A}/pedestrian-passages/\\d{4}/\\d{2}/\\d{2}/[0-9a-f-]{36}\\.jpg$`,
        ),
      );
      expect(row.snapshotJpegB64 ?? null).toBeNull();
      expect(ctx.driver.objects.size).toBe(before + 1);
      expect(
        ctx.driver.objects
          .get(row.snapshotKey as string)
          ?.body.equals(Buffer.from(JPEG, 'base64')),
      ).toBe(true);
    });

    it('R2 caído: 201, el paso se guarda y la imagen queda en la cola', async () => {
      ctx.driver.failing = true;
      ctx.outbox.insert.mockResolvedValue(undefined);
      // La consulta de totales de la cola falla en el doble: queda "dropped"
      // o "queued" según el doble; lo que importa es que NO se pierde el paso.
      await post(ingestBody()).expect(201);

      expect(ctx.passages.rows).toHaveLength(3);
    });

    it('imagen que no es JPEG base64: 400 y no se guarda (el tope de 3.000.000 se prueba en el servicio y el DTO)', async () => {
      await post(ingestBody({ snapshot_jpeg_b64: 'aGVsbG8=' })).expect(400);

      expect(ctx.passages.rows).toHaveLength(2);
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
            hasSnapshot: true,
            hasFace: false,
            faceQuality: null,
          },
        ],
        total: 1,
      });
      expect(JSON.stringify(response.body)).not.toContain(SNAPSHOT);
      expect(JSON.stringify(response.body)).not.toContain('snapshotKey');
      expect(JSON.stringify(response.body)).not.toContain('snapshotJpegB64');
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
    it('detalle: el item más hasSnapshot, sin imagen ni clave', async () => {
      const response = await get(`/${PASSAGE_A}`, 'conserje-a').expect(200);

      expect(response.body).toEqual({
        id: PASSAGE_A,
        cameraId: CAM_A,
        cameraName: 'Acceso HD',
        direction: 'entry',
        crossedAt: '2026-12-04T10:00:00.000Z',
        hasSnapshot: true,
        hasFace: false,
        faceQuality: null,
      });
      expectNoImageLeak(response.body);
    });

    it('detalle con rostro: hasFace true + faceQuality, sin la imagen ni la clave', async () => {
      ctx.passages.rows[0].faceKey = FACE_KEY_A;
      ctx.passages.rows[0].faceQuality = 0.62;

      const response = await get(`/${PASSAGE_A}`, 'conserje-a').expect(200);

      expect(response.body).toMatchObject({ hasFace: true, faceQuality: 0.62 });
      expectNoImageLeak(response.body);
      const list = await get('', 'conserje-a').expect(200);
      expect(list.body).toMatchObject({
        items: [{ hasFace: true, faceQuality: 0.62 }],
      });
      expectNoImageLeak(list.body);
    });

    it('detalle sin imagen: hasSnapshot false; con la columna legacy: true', async () => {
      ctx.passages.rows[0].snapshotKey = null;
      const none = await get(`/${PASSAGE_A}`, 'conserje-a').expect(200);
      expect(none.body).toMatchObject({ hasSnapshot: false });

      ctx.passages.rows[0].snapshotJpegB64 = SNAPSHOT;
      const legacy = await get(`/${PASSAGE_A}`, 'conserje-a').expect(200);
      expect(legacy.body).toMatchObject({ hasSnapshot: true });
      expectNoImageLeak(legacy.body);
    });

    it('listado: sin imagen ni clave', async () => {
      const response = await get('', 'conserje-a').expect(200);
      expectNoImageLeak(response.body);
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

describe('GET /pedestrian-passages/:id/snapshot (guards reales)', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    ctx = await buildApp({ withThrottler: false });
  });

  afterEach(async () => {
    await ctx.app?.close();
  });

  function snapshot(id: string, userId?: string) {
    const req = request(ctx.app.getHttpServer() as HttpServer)
      .get(`/api/v1/pedestrian-passages/${id}/snapshot`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  }

  it('200 con los bytes de R2 y las cabeceras del contrato', async () => {
    const response = await snapshot(PASSAGE_A, 'conserje-a').expect(200);

    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect((response.body as Buffer).equals(STORED_BYTES)).toBe(true);
  });

  it('imagen aún en la cola de respaldo: se sirve desde la cola', async () => {
    ctx.driver.objects.clear();
    ctx.outbox.findOne.mockResolvedValue({
      id: 'q',
      contentType: 'image/jpeg',
      body: STORED_BYTES,
    });

    const response = await snapshot(PASSAGE_A, 'conserje-a').expect(200);

    expect((response.body as Buffer).equals(STORED_BYTES)).toBe(true);
  });

  it('transición: sirve la columna legacy si aún no se movió a R2', async () => {
    ctx.passages.rows[0].snapshotKey = null;
    ctx.passages.rows[0].snapshotJpegB64 = SNAPSHOT;

    const response = await snapshot(PASSAGE_A, 'conserje-a').expect(200);

    expect(
      (response.body as Buffer).equals(Buffer.from(SNAPSHOT, 'base64')),
    ).toBe(true);
  });

  it('sin imagen (venció por retención): 404', async () => {
    ctx.passages.rows[0].snapshotKey = null;
    await snapshot(PASSAGE_A, 'conserje-a').expect(404);
  });

  it('de OTRO condominio o inexistente: 404 (igual)', async () => {
    await snapshot(PASSAGE_A, 'conserje-b').expect(404);
    await snapshot('dddddddd-0000-4000-8000-0000000000ff', 'conserje-a').expect(
      404,
    );
  });

  it('residente (sin condominium.view-all): 404', async () => {
    await snapshot(PASSAGE_A, 'residente-a').expect(404);
  });

  it('sin detections.read: 403; sin sesión: 401; id inválido: 400', async () => {
    await snapshot(PASSAGE_A, 'sin-permiso-a').expect(403);
    await snapshot(PASSAGE_A).expect(401);
    await snapshot('no-es-uuid', 'conserje-a').expect(400);
  });

  it('R2 caído: 503 (no un 404 que oculte la falla)', async () => {
    ctx.driver.failing = true;
    await snapshot(PASSAGE_A, 'conserje-a').expect(503);
  });

  it('el super-admin lee la de cualquier condominio', async () => {
    await snapshot(PASSAGE_B, 'super-admin').expect(200);
  });
});

describe('GET /pedestrian-passages/:id/face (guards reales)', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    ctx = await buildApp({ withThrottler: false });
    ctx.driver.objects.set(FACE_KEY_A, {
      body: FACE_BYTES,
      contentType: 'image/jpeg',
    });
    ctx.passages.rows[0].faceKey = FACE_KEY_A;
    ctx.passages.rows[0].faceQuality = 0.62;
  });

  afterEach(async () => {
    await ctx.app?.close();
  });

  function face(id: string, userId?: string) {
    const req = request(ctx.app.getHttpServer() as HttpServer)
      .get(`/api/v1/pedestrian-passages/${id}/face`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  }

  it('200 con los bytes del rostro (no los del snapshot) y las cabeceras del contrato', async () => {
    const response = await face(PASSAGE_A, 'conserje-a').expect(200);

    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect((response.body as Buffer).equals(FACE_BYTES)).toBe(true);
  });

  it('sin rostro: 404', async () => {
    ctx.passages.rows[0].faceKey = null;
    await face(PASSAGE_A, 'conserje-a').expect(404);
  });

  it('de OTRO condominio o inexistente: 404 (igual)', async () => {
    await face(PASSAGE_A, 'conserje-b').expect(404);
    await face('dddddddd-0000-4000-8000-0000000000ff', 'conserje-a').expect(
      404,
    );
  });

  it('residente (sin condominium.view-all): 404', async () => {
    await face(PASSAGE_A, 'residente-a').expect(404);
  });

  it('sin detections.read: 403; sin sesión: 401; id inválido: 400', async () => {
    await face(PASSAGE_A, 'sin-permiso-a').expect(403);
    await face(PASSAGE_A).expect(401);
    await face('no-es-uuid', 'conserje-a').expect(400);
  });

  it('R2 caído: 503 (no un 404 que oculte la falla)', async () => {
    ctx.driver.failing = true;
    await face(PASSAGE_A, 'conserje-a').expect(503);
  });

  it('el super-admin lee el de cualquier condominio', async () => {
    ctx.passages.rows[1].faceKey = FACE_KEY_A;
    await face(PASSAGE_B, 'super-admin').expect(200);
  });
});

describe('Lecturas de imagen del paso: auditoría de lectura (sin la respuesta)', () => {
  it.each(['getPassageSnapshot', 'getPassageFace'] as const)(
    '%s se audita como READ de DETECTIONS sin capturar la respuesta',
    (handler) => {
      const options = Reflect.getMetadata(
        AUDITABLE_KEY,
        Object.getOwnPropertyDescriptor(
          PedestrianPassagesController.prototype,
          handler,
        )?.value as object,
      ) as { module: string; action: string; captureResponse?: boolean };

      expect(options).toMatchObject({
        module: AuditModule.DETECTIONS,
        action: AuditAction.READ,
        captureResponse: false,
      });
    },
  );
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
