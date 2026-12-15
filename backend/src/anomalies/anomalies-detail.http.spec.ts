import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import { DataSource, FindOperator, type Repository } from 'typeorm';
import { AnomaliesController } from './anomalies.controller';
import { AnomaliesService } from './anomalies.service';
import type { AnomalyEvent } from './entities/anomaly-event.entity';
import type { Camera } from '../cameras/entities/camera.entity';
import type { VisionAnalysisService } from './services/vision-analysis.service';
import type { NotificationsGateway } from '../notifications/notifications.gateway';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import { TenantInterceptor } from '../common/tenant/tenant.interceptor';
import { PLATFORM_SUPER_ADMIN_ROLE } from '../common/tenant/tenant-context.types';
import { User } from '../users/entities/user.entity';
import type { MediaService } from '../storage/media.service';
import { MediaService as RealMediaService } from '../storage/media.service';
import { StorageService } from '../storage/storage.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import type { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ANOMALY_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ANOMALY_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const MISSING = 'cccccccc-0000-4000-8000-00000000000c';
/** JPEG mínimo válido (base64) que sigue en la columna legacy. */
const SNAPSHOT = '/9j/AAAA';
const SNAPSHOT_BYTES = Buffer.from(SNAPSHOT, 'base64');
const KEY_A = `org/${ORG_A}/anomalies/2026/12/04/dddddddd-0000-4000-8000-00000000000d.jpg`;
const KEY_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const ANOMALY_NO_IMAGE = 'eeeeeeee-0000-4000-8000-00000000000e';
const ANOMALY_LEGACY = 'ffffffff-0000-4000-8000-00000000000f';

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

const ANOMALIES: Array<Partial<AnomalyEvent>> = [
  {
    id: ANOMALY_A,
    organizationId: ORG_A,
    cameraId: 'porton',
    anomalyType: 'loitering',
    snapshotKey: KEY_A,
    snapshotJpegB64: null,
  },
  {
    id: ANOMALY_B,
    organizationId: ORG_B,
    cameraId: 'patio',
    anomalyType: 'intrusion',
    snapshotKey: `org/${ORG_B}/anomalies/2026/12/04/bbbbbbbb-0000-4000-8000-00000000000b.jpg`,
    snapshotJpegB64: null,
  },
  {
    id: ANOMALY_NO_IMAGE,
    organizationId: ORG_A,
    cameraId: 'porton',
    anomalyType: 'loitering',
    snapshotKey: null,
    snapshotJpegB64: null,
  },
  {
    // Aún sin traspasar: la imagen sigue en la columna legacy.
    id: ANOMALY_LEGACY,
    organizationId: ORG_A,
    cameraId: 'porton',
    anomalyType: 'loitering',
    snapshotKey: null,
    snapshotJpegB64: SNAPSHOT,
  },
];

/** Recorre el JSON: ni base64 de JPEG, ni claves de objeto, ni columnas de imagen. */
function expectNoImageLeak(body: unknown): void {
  const text = JSON.stringify(body);
  expect(text).not.toContain('/9j/');
  expect(text).not.toMatch(/org\/[0-9a-f-]{36}\//);
  expect(text).not.toContain('snapshotKey');
  expect(text).not.toContain('snapshotJpegB64');
}

/** `where` objeto de TypeORM: igualdad o `In(...)`. */
function matches(
  row: Partial<AnomalyEvent>,
  where: Record<string, unknown>,
): boolean {
  const record = row as Record<string, unknown>;
  return Object.entries(where).every(([key, expected]) => {
    if (expected instanceof FindOperator) {
      return (expected.value as unknown[]).includes(record[key]);
    }
    return record[key] === expected;
  });
}

/**
 * Fase 4 · P6.R (D13): `GET /anomalies/:id` por HTTP con los guards REALES
 * (`AuthGuard` + `AuthorizationGuard`), el `TenantInterceptor` real y el
 * servicio real. Es donde el conserje pide la foto que el evento
 * `security:anomaly_highlight` ya no lleva.
 */
describe('GET /anomalies/:id y /:id/snapshot (sesión humana, acotado al condominio)', () => {
  let app: INestApplication | undefined;
  const driver = new MemoryStorageDriver();
  const outboxFindOne = jest.fn();
  const findOne = jest.fn(({ where }: { where: Record<string, unknown> }) =>
    Promise.resolve(ANOMALIES.find((row) => matches(row, where)) ?? null),
  );

  beforeEach(async () => {
    findOne.mockClear();
    driver.failing = false;
    driver.objects.clear();
    driver.objects.set(KEY_A, { body: KEY_BYTES, contentType: 'image/jpeg' });
    outboxFindOne.mockReset();
    outboxFindOne.mockResolvedValue(null);
    const media: MediaService = new RealMediaService(
      new StorageService(driver),
      { findOne: outboxFindOne } as unknown as Repository<MediaOutboxItem>,
    );
    const service = new AnomaliesService(
      { findOne } as unknown as Repository<AnomalyEvent>,
      { find: () => Promise.resolve([]) } as unknown as Repository<Camera>,
      {} as VisionAnalysisService,
      {} as NotificationsGateway,
      media,
    );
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

    const moduleRef = await Test.createTestingModule({
      controllers: [AnomaliesController],
      providers: [
        AuthGuard,
        AuthorizationGuard,
        { provide: AnomaliesService, useValue: service },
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
    })
      .overrideGuard(ServiceApiKeyGuard)
      .useValue({ canActivate: () => false })
      .compile();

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

  function httpServer(): HttpServer {
    if (!app) {
      throw new Error('La app de prueba no se inició');
    }
    return app.getHttpServer() as HttpServer;
  }

  function getAnomaly(id: string, userId?: string) {
    const req = request(httpServer()).get(`/api/v1/anomalies/${id}`);
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  }

  function getSnapshot(id: string, userId?: string) {
    const req = request(httpServer())
      .get(`/api/v1/anomalies/${id}/snapshot`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  }

  it('conserje del condominio: 200 con hasSnapshot y SIN la imagen ni la clave', async () => {
    const response = await getAnomaly(ANOMALY_A, 'conserje-a').expect(200);

    expect(response.body).toEqual(
      expect.objectContaining({
        id: ANOMALY_A,
        organizationId: ORG_A,
        hasSnapshot: true,
      }),
    );
    expectNoImageLeak(response.body);
    expect(findOne).toHaveBeenCalledWith({
      where: { id: ANOMALY_A, organizationId: ORG_A },
    });
  });

  it('anomalía de OTRO condominio: 404 (igual que una inexistente)', async () => {
    await getAnomaly(ANOMALY_A, 'conserje-b').expect(404);
    await getAnomaly(MISSING, 'conserje-a').expect(404);
  });

  it('residente (detections.read sin condominium.view-all): 404 sin consultar', async () => {
    await getAnomaly(ANOMALY_A, 'residente-a').expect(404);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('sin detections.read: 403', async () => {
    await getAnomaly(ANOMALY_A, 'sin-permiso-a').expect(403);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('sin sesión: 401', async () => {
    await getAnomaly(ANOMALY_A).expect(401);
  });

  it('id que no es UUID: 400 (ParseUUIDPipe)', async () => {
    await getAnomaly('no-es-uuid', 'conserje-a').expect(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('hasSnapshot: false sin imagen; true con la columna legacy (transición)', async () => {
    const none = await getAnomaly(ANOMALY_NO_IMAGE, 'conserje-a').expect(200);
    expect(none.body).toEqual(expect.objectContaining({ hasSnapshot: false }));
    expectNoImageLeak(none.body);

    const legacy = await getAnomaly(ANOMALY_LEGACY, 'conserje-a').expect(200);
    expect(legacy.body).toEqual(expect.objectContaining({ hasSnapshot: true }));
    expectNoImageLeak(legacy.body);
  });

  describe('GET /anomalies/:id/snapshot', () => {
    it('conserje del condominio: 200 con los bytes de R2 y las cabeceras del contrato', async () => {
      const response = await getSnapshot(ANOMALY_A, 'conserje-a').expect(200);

      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect((response.body as Buffer).equals(KEY_BYTES)).toBe(true);
    });

    it('imagen aún en la cola de respaldo: se sirve desde la cola', async () => {
      driver.objects.clear();
      outboxFindOne.mockResolvedValue({
        id: 'q-1',
        contentType: 'image/jpeg',
        body: KEY_BYTES,
      });

      const response = await getSnapshot(ANOMALY_A, 'conserje-a').expect(200);

      expect((response.body as Buffer).equals(KEY_BYTES)).toBe(true);
    });

    it('transición: sirve la columna legacy si aún no se movió a R2', async () => {
      const response = await getSnapshot(ANOMALY_LEGACY, 'conserje-a').expect(
        200,
      );

      expect(response.headers['content-type']).toBe('image/jpeg');
      expect((response.body as Buffer).equals(SNAPSHOT_BYTES)).toBe(true);
    });

    it('sin imagen: 404 (igual que un recurso ajeno)', async () => {
      const response = await getSnapshot(ANOMALY_NO_IMAGE, 'conserje-a').expect(
        404,
      );
      const foreign = await getSnapshot(ANOMALY_B, 'conserje-a').expect(404);
      expect(response.headers['cache-control']).toBeUndefined();
      expect(foreign.status).toBe(response.status);
    });

    it('la clave sin objeto en R2 ni en la cola: 404', async () => {
      driver.objects.clear();
      await getSnapshot(ANOMALY_A, 'conserje-a').expect(404);
    });

    it('R2 caído (y sin cola): 503, no un 404 que oculte la falla', async () => {
      driver.failing = true;
      await getSnapshot(ANOMALY_A, 'conserje-a').expect(503);
    });

    it('anomalía de OTRO condominio: 404; inexistente: 404', async () => {
      await getSnapshot(ANOMALY_A, 'conserje-b').expect(404);
      await getSnapshot(MISSING, 'conserje-a').expect(404);
    });

    it('residente (sin condominium.view-all): 404 sin consultar', async () => {
      await getSnapshot(ANOMALY_A, 'residente-a').expect(404);
      expect(findOne).not.toHaveBeenCalled();
    });

    it('sin detections.read: 403', async () => {
      await getSnapshot(ANOMALY_A, 'sin-permiso-a').expect(403);
      expect(findOne).not.toHaveBeenCalled();
    });

    it('sin sesión: 401', async () => {
      await getSnapshot(ANOMALY_A).expect(401);
    });

    it('id que no es UUID: 400', async () => {
      await getSnapshot('no-es-uuid', 'conserje-a').expect(400);
    });

    it('super-admin: la de cualquier condominio', async () => {
      driver.objects.set(
        `org/${ORG_B}/anomalies/2026/12/04/bbbbbbbb-0000-4000-8000-00000000000b.jpg`,
        { body: KEY_BYTES, contentType: 'image/jpeg' },
      );
      await getSnapshot(ANOMALY_B, 'super-admin').expect(200);
    });
  });

  it('super-admin: la de cualquier condominio', async () => {
    const response = await getAnomaly(ANOMALY_B, 'super-admin').expect(200);
    expect(response.body).toEqual(
      expect.objectContaining({ id: ANOMALY_B, organizationId: ORG_B }),
    );
  });

  it('la ruta de zonas del Guardián sigue en su propio handler (no la captura :id)', async () => {
    // ServiceApiKeyGuard simulado en `false`: 403 del guard de la key, no
    // un 400 de ParseUUIDPipe de `:id`.
    await request(httpServer())
      .get(`/api/v1/anomalies/cameras/${ANOMALY_A}/zones`)
      .expect(403);
  });
});
