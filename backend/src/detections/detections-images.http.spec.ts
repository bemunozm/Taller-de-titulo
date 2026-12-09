import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { PLATFORM_SUPER_ADMIN_ROLE } from '../common/tenant/tenant-context.types';
import { TenantInterceptor } from '../common/tenant/tenant.interceptor';
import { Camera } from '../cameras/entities/camera.entity';
import { DoorOpenAuditor } from '../hub/door-open-auditor';
import { HubGateway } from '../hub/hub.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';
import { MediaService } from '../storage/media.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { StorageService } from '../storage/storage.service';
import { STORAGE_DRIVER } from '../storage/storage.types';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { VisitsService } from '../visits/visits.service';
import { DetectionsController } from './detections.controller';
import { DetectionsService } from './detections.service';
import { GateSafetyService } from '../gate-safety/gate-safety.service';
import {
  asGateSafetyService,
  createGateSafetyDouble,
} from './gate-safety.double';
import { AccessAttempt } from './entities/access-attempt.entity';
import { PlateDetection } from './entities/plate-detection.entity';
import { VehiclePassagesService } from './vehicle-passages.service';
import { AuditSearchRecorder } from '../audit/audit-search-recorder';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const KEY = (org: string, name: string) =>
  `org/${org}/plates/2026/12/04/aaaaaaaa-aaaa-4aaa-8aaa-${name}.jpg`;

const D_OWN = 'dddddddd-0000-4000-8000-000000000001'; // A, patente de la familia
const D_OTHER_PLATE = 'dddddddd-0000-4000-8000-000000000002'; // A, otra patente
const D_ORG_B = 'dddddddd-0000-4000-8000-000000000003'; // B
const D_ANON = 'dddddddd-0000-4000-8000-000000000004'; // A, anonimizada
const D_NO_IMG = 'dddddddd-0000-4000-8000-000000000005'; // A, sin imágenes
const D_LEGACY = 'dddddddd-0000-4000-8000-000000000006'; // A, recorte legacy en meta
const D_BEFORE = 'dddddddd-0000-4000-8000-000000000007'; // A, familia pero ANTES del registro
const D_MISSING = 'dddddddd-0000-4000-8000-0000000000ff';

const CROP_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]);
const FRAME_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x0a, 0x0b, 0x0c]);
const LEGACY_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe2, 9, 9]).toString(
  'base64',
);
const VEHICLE_REGISTERED_AT = new Date('2026-12-01T00:00:00Z');

function user(
  id: string,
  permissions: string[],
  role = 'Rol de prueba',
  familyId: string | null = null,
) {
  return {
    id,
    roles: [{ name: role, permissions: permissions.map((name) => ({ name })) }],
    family: familyId ? { id: familyId } : null,
  };
}

const USERS: Record<string, ReturnType<typeof user>> = {
  'conserje-a': user('conserje-a', [
    'detections.read',
    'detections.approve',
    'condominium.view-all',
  ]),
  'conserje-b': user('conserje-b', ['detections.read', 'condominium.view-all']),
  'residente-a': user('residente-a', ['detections.read'], 'Residente', 'fam-1'),
  'residente-sin-familia': user('residente-sin-familia', ['detections.read']),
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
  'residente-sin-familia': ORG_A,
  'sin-permiso-a': ORG_A,
  'conserje-b': ORG_B,
};

function detection(
  id: string,
  overrides: Partial<PlateDetection> = {},
): PlateDetection {
  return {
    id,
    organizationId: ORG_A,
    cameraId: 'cam-a',
    plate: 'ABCD12',
    plate_raw: null,
    det_confidence: 0.9,
    ocr_confidence: 0.9,
    full_frame_path: null,
    plateCropKey: KEY(ORG_A, `${id.slice(-12)}-crop`),
    fullFrameKey: KEY(ORG_A, `${id.slice(-12)}-frame`),
    meta: { direction: 'entry' },
    anonymizedAt: null,
    createdAt: new Date('2026-12-04T10:00:00Z'),
    ...overrides,
  } as PlateDetection;
}

function seed(): PlateDetection[] {
  return [
    detection(D_OWN),
    detection(D_OTHER_PLATE, { plate: 'ZZZZ99' }),
    detection(D_ORG_B, {
      organizationId: ORG_B,
      plateCropKey: KEY(ORG_B, `${D_ORG_B.slice(-12)}-crop`),
      fullFrameKey: null,
    }),
    detection(D_ANON, { anonymizedAt: new Date('2026-12-04T12:00:00Z') }),
    detection(D_NO_IMG, { plateCropKey: null, fullFrameKey: null }),
    detection(D_LEGACY, {
      plateCropKey: null,
      fullFrameKey: null,
      // Estado de la transición: base64 y ruta aún en la fila.
      full_frame_path: '/data/lpr/frame.jpg',
      meta: {
        direction: 'entry',
        snapshot_jpeg_b64: LEGACY_B64,
      },
    }),
    detection(D_BEFORE, { createdAt: new Date('2026-11-01T10:00:00Z') }),
  ];
}

/**
 * QueryBuilder que EVALÚA las condiciones que genera el servicio real
 * (id, anonimización, condominio y patentes de la familia desde el registro
 * del vehículo), para que el test ejerza la autorización de verdad.
 */
class EvaluatingQb<T> {
  private sql: string[] = [];
  private params: Record<string, unknown> = {};
  constructor(
    private readonly rows: T[],
    private readonly detectionOf: (row: T) => PlateDetection,
    private readonly orgOf: (row: T) => string | null,
  ) {
    for (const method of [
      'leftJoinAndSelect',
      'leftJoin',
      'addSelect',
      'orderBy',
      'addOrderBy',
      'take',
      'skip',
      'update',
      'set',
      'returning',
    ]) {
      (this as unknown as Record<string, unknown>)[method] = () => this;
    }
  }
  where(sql: string, params?: Record<string, unknown>) {
    return this.andWhere(sql, params);
  }
  andWhere(sql: string, params?: Record<string, unknown>) {
    this.sql.push(sql);
    Object.assign(this.params, params ?? {});
    return this;
  }
  private matches(row: T): boolean {
    const det = this.detectionOf(row);
    if (this.sql.some((s) => s.includes('1 = 0'))) return false;
    if (
      typeof this.params.detectionId === 'string' &&
      det.id !== this.params.detectionId
    )
      return false;
    if (
      this.sql.some((s) => s.includes('anonymizedAt IS NULL')) &&
      det.anonymizedAt
    )
      return false;
    if (
      typeof this.params.tenantOrgId === 'string' &&
      this.orgOf(row) !== this.params.tenantOrgId
    )
      return false;
    const familyKeys = Object.keys(this.params).filter((k) =>
      /^familyPlate\d+$/.test(k),
    );
    if (familyKeys.length > 0) {
      return familyKeys.some((k) => {
        const index = k.replace('familyPlate', '');
        const since = this.params[`familyPlateSince${index}`] as Date;
        return (
          det.plate.toUpperCase() === this.params[k] &&
          det.createdAt.getTime() >= since.getTime()
        );
      });
    }
    return true;
  }
  getOne() {
    return Promise.resolve(this.rows.find((r) => this.matches(r)) ?? null);
  }
  getMany() {
    return Promise.resolve(this.rows.filter((r) => this.matches(r)));
  }
  getManyAndCount() {
    const rows = this.rows.filter((r) => this.matches(r));
    return Promise.resolve([rows, rows.length] as [T[], number]);
  }
  execute() {
    return Promise.resolve({ affected: 0 });
  }
}

async function buildApp() {
  const detections = seed();
  const attempts = detections
    .filter((d) => d.plateCropKey || d.meta?.snapshot_jpeg_b64)
    .map(
      (d, i) =>
        ({
          id: `eeeeeeee-0000-4000-8000-00000000000${i}`,
          decision: 'Pendiente',
          organizationId: d.organizationId,
          detection: d,
          detectionId: d.id,
          passageId: null,
          residente: null,
        }) as unknown as AccessAttempt,
    );
  const storage = new MemoryStorageDriver();
  await storage.put(
    KEY(ORG_A, `${D_OWN.slice(-12)}-crop`),
    CROP_BYTES,
    'image/jpeg',
  );
  await storage.put(
    KEY(ORG_A, `${D_OWN.slice(-12)}-frame`),
    FRAME_BYTES,
    'image/jpeg',
  );
  await storage.put(
    KEY(ORG_A, `${D_OTHER_PLATE.slice(-12)}-crop`),
    CROP_BYTES,
    'image/jpeg',
  );
  await storage.put(
    KEY(ORG_A, `${D_BEFORE.slice(-12)}-crop`),
    CROP_BYTES,
    'image/jpeg',
  );
  await storage.put(KEY(ORG_B, 'x'), CROP_BYTES, 'image/jpeg');
  // El objeto de D_ORG_B existe en R2, pero NO se sirve a otro condominio.
  await storage.put(
    KEY(ORG_B, `${D_ORG_B.slice(-12)}-crop`),
    CROP_BYTES,
    'image/jpeg',
  );
  await storage.put(
    KEY(ORG_A, `${D_ANON.slice(-12)}-crop`),
    CROP_BYTES,
    'image/jpeg',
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
  };
  const outbox = { findOne: jest.fn().mockResolvedValue(null) };

  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
    controllers: [DetectionsController],
    providers: [
      AuthGuard,
      AuthorizationGuard,
      TenantContextService,
      {
        provide: AuditSearchRecorder,
        useValue: {
          recordAccessHistorySearch: jest.fn().mockResolvedValue(undefined),
        },
      },
      DetectionsService,
      {
        provide: GateSafetyService,
        useValue: asGateSafetyService(createGateSafetyDouble()),
      },
      MediaService,
      StorageService,
      { provide: STORAGE_DRIVER, useValue: storage },
      { provide: getRepositoryToken(MediaOutboxItem), useValue: outbox },
      { provide: getDataSourceToken(), useValue: dataSource },
      {
        provide: getRepositoryToken(PlateDetection),
        useValue: {
          createQueryBuilder: () =>
            new EvaluatingQb(
              detections,
              (d) => d,
              (d) => d.organizationId,
            ),
        },
      },
      {
        provide: getRepositoryToken(AccessAttempt),
        useValue: {
          createQueryBuilder: () =>
            new EvaluatingQb(
              attempts,
              (a) => a.detection,
              (a) => a.organizationId,
            ),
        },
      },
      {
        provide: getRepositoryToken(Camera),
        // Las cámaras se guardan por `mountPath` ('cam-a') en estas lecturas.
        useValue: {
          find: () =>
            Promise.resolve([
              {
                id: 'cccccccc-0000-4000-8000-00000000000c',
                name: 'Portón principal',
                mountPath: 'cam-a',
              },
            ]),
        },
      },
      {
        provide: getRepositoryToken(User),
        useValue: {
          findOne: ({ where }: { where: { id: string } }) =>
            Promise.resolve(USERS[where.id] ?? null),
        },
      },
      {
        provide: UsersService,
        useValue: {
          findByFamily: (familyId: string) =>
            Promise.resolve(
              familyId === 'fam-1' ? [{ id: 'residente-a' }] : [],
            ),
        },
      },
      {
        provide: VehiclesService,
        useValue: {
          findByOwnerIds: () =>
            Promise.resolve([
              { plate: 'abcd12', scopeSince: VEHICLE_REGISTERED_AT },
            ]),
        },
      },
      { provide: NotificationsService, useValue: {} },
      { provide: HubGateway, useValue: {} },
      { provide: DoorOpenAuditor, useValue: { record: jest.fn() } },
      { provide: VisitsService, useValue: {} },
      { provide: ConfigService, useValue: { get: () => undefined } },
      {
        provide: VehiclePassagesService,
        useValue: {
          attachPassages: (rows: AccessAttempt[]) =>
            Promise.resolve(
              rows.map((row) => ({
                ...row,
                passage: {
                  sightings: [
                    {
                      detectionId: row.detection.id,
                      hasCrop: true,
                      hasFrame: false,
                    },
                  ],
                },
              })),
            ),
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
    .useValue({ canActivate: () => false })
    .compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalInterceptors(new TenantInterceptor(dataSource as never));
  await app.init();
  return { app, storage, outbox };
}

/** Recorre el JSON: ningún base64 de imagen, clave de R2, ruta ni campo legacy. */
function expectNoImageLeak(body: unknown): void {
  const json = JSON.stringify(body);
  expect(json).not.toContain('/9j/');
  expect(json).not.toContain('org/');
  expect(json).not.toContain(LEGACY_B64);
  for (const field of [
    'plateCropKey',
    'fullFrameKey',
    'full_frame_path',
    'fullFramePath',
    'snapshot_jpeg_b64',
    'full_frame_jpeg_b64',
  ]) {
    expect(json).not.toContain(field);
  }
}

describe('Imágenes de detecciones por HTTP (guards reales)', () => {
  let app: INestApplication;
  let ctx: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    ctx = await buildApp();
    app = ctx.app;
  });
  afterEach(async () => {
    await app?.close();
  });

  const get = (path: string, userId?: string) => {
    const req = request(app.getHttpServer() as HttpServer).get(
      `/api/v1/detections${path}`,
    );
    return userId ? req.set('Cookie', `session=${userId}`) : req;
  };

  describe('GET /detections/plates/:id/crop y /frame', () => {
    it('200 con los bytes, Content-Type, Cache-Control privado y nosniff', async () => {
      const crop = await get(`/plates/${D_OWN}/crop`, 'conserje-a').expect(200);
      const frame = await get(`/plates/${D_OWN}/frame`, 'conserje-a').expect(
        200,
      );

      expect(crop.headers['content-type']).toContain('image/jpeg');
      expect(crop.headers['cache-control']).toBe('private, no-store');
      expect(crop.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.from(crop.body as Buffer).equals(CROP_BYTES)).toBe(true);
      expect(Buffer.from(frame.body as Buffer).equals(FRAME_BYTES)).toBe(true);
    });

    it('sin sesión: 401', async () => {
      await get(`/plates/${D_OWN}/crop`).expect(401);
      await get(`/plates/${D_OWN}/frame`).expect(401);
    });

    it('sin detections.read: 403', async () => {
      await get(`/plates/${D_OWN}/crop`, 'sin-permiso-a').expect(403);
      await get(`/plates/${D_OWN}/frame`, 'sin-permiso-a').expect(403);
    });

    it('id que no es UUID: 400', async () => {
      await get('/plates/no-es-uuid/crop', 'conserje-a').expect(400);
    });

    it.each([
      ['de otro condominio', D_ORG_B],
      ['anonimizada', D_ANON],
      ['sin imágenes', D_NO_IMG],
      ['inexistente', D_MISSING],
    ])('detección %s: 404 con el mismo mensaje', async (_name, id) => {
      const crop = await get(`/plates/${id}/crop`, 'conserje-a').expect(404);
      const frame = await get(`/plates/${id}/frame`, 'conserje-a').expect(404);

      expect(crop.body).toMatchObject({ message: 'Imagen no encontrada' });
      expect(frame.body).toMatchObject({ message: 'Imagen no encontrada' });
    });

    it('el conserje de OTRO condominio no ve la imagen del A (aunque el objeto exista)', async () => {
      await get(`/plates/${D_OWN}/crop`, 'conserje-b').expect(404);
      await get(`/plates/${D_OWN}/frame`, 'conserje-b').expect(404);
    });

    it('super-admin ve la de cualquier condominio', async () => {
      await get(`/plates/${D_ORG_B}/crop`, 'super-admin').expect(200);
    });

    it('residente: sí la de la patente de su familia posterior al registro del vehículo', async () => {
      await get(`/plates/${D_OWN}/crop`, 'residente-a').expect(200);
      await get(`/plates/${D_OWN}/frame`, 'residente-a').expect(200);
    });

    it('residente sin condominium.view-all: 404 en la de otra patente del condominio', async () => {
      await get(`/plates/${D_OTHER_PLATE}/crop`, 'residente-a').expect(404);
      await get(`/plates/${D_OTHER_PLATE}/frame`, 'residente-a').expect(404);
    });

    it('residente: 404 en la lectura de su patente ANTERIOR al registro del vehículo', async () => {
      await get(`/plates/${D_BEFORE}/crop`, 'residente-a').expect(404);
    });

    it('residente sin familia: 404 en todo', async () => {
      await get(`/plates/${D_OWN}/crop`, 'residente-sin-familia').expect(404);
      await get(`/plates/${D_OWN}/frame`, 'residente-sin-familia').expect(404);
    });

    it('transición: el recorte legacy en meta se sirve; el cuadro (sin legacy) da 404', async () => {
      const crop = await get(`/plates/${D_LEGACY}/crop`, 'conserje-a').expect(
        200,
      );

      expect(Buffer.from(crop.body as Buffer).toString('base64')).toBe(
        LEGACY_B64,
      );
      expect(crop.headers['cache-control']).toBe('private, no-store');
      await get(`/plates/${D_LEGACY}/frame`, 'conserje-a').expect(404);
    });

    it('clave sin objeto en R2 (y sin legacy): 404', async () => {
      ctx.storage.objects.clear();

      await get(`/plates/${D_OWN}/crop`, 'conserje-a').expect(404);
    });

    it('R2 caído: 503 (no se confunde con "no existe")', async () => {
      ctx.storage.failing = true;

      await get(`/plates/${D_OWN}/crop`, 'conserje-a').expect(503);
    });

    it('la imagen todavía en la cola de respaldo se sirve desde la cola', async () => {
      ctx.storage.objects.clear();
      ctx.outbox.findOne.mockResolvedValue({
        contentType: 'image/jpeg',
        body: CROP_BYTES,
      });

      const response = await get(`/plates/${D_OWN}/crop`, 'conserje-a').expect(
        200,
      );

      expect(Buffer.from(response.body as Buffer).equals(CROP_BYTES)).toBe(
        true,
      );
    });
  });

  describe('las rutas existentes siguen resolviendo (orden de rutas) y salen sin imágenes', () => {
    it('GET /detections/plates: lista con flags, sin base64, rutas ni claves', async () => {
      const response = await get('/plates', 'conserje-a').expect(200);
      const rows = response.body as Array<Record<string, unknown>>;

      expect(rows.length).toBeGreaterThan(0);
      const own = rows.find((r) => r.id === D_OWN);
      expect(own).toMatchObject({ hasCrop: true, hasFrame: true });
      expect(rows.find((r) => r.id === D_NO_IMG)).toMatchObject({
        hasCrop: false,
        hasFrame: false,
      });
      expect(rows.find((r) => r.id === D_LEGACY)).toMatchObject({
        hasCrop: true,
        hasFrame: false,
      });
      expectNoImageLeak(response.body);
    });

    it('GET /detections/plates (residente): solo las patentes de su familia posteriores al registro', async () => {
      const response = await get('/plates', 'residente-a').expect(200);

      const ids = (response.body as Array<{ id: string }>).map((r) => r.id);
      expect(ids).toContain(D_OWN);
      // Otra patente, otro condominio y lectura previa al registro: fuera.
      for (const hidden of [D_OTHER_PLATE, D_ORG_B, D_BEFORE]) {
        expect(ids).not.toContain(hidden);
      }
      expectNoImageLeak(response.body);
    });

    it('GET /detections/plates/attempts: detección embebida con flags y sightings con flags', async () => {
      const response = await get('/plates/attempts', 'conserje-a').expect(200);
      const { items: rows, total } = response.body as {
        items: Array<{
          detection: Record<string, unknown>;
          passage: { sightings: Array<Record<string, unknown>> };
        }>;
        total: number;
      };

      expect(rows.length).toBeGreaterThan(0);
      expect(total).toBe(rows.length);
      expect(rows[0].detection).toHaveProperty('hasCrop');
      expect(rows[0].detection.cameraName).toBe('Portón principal');
      expect(rows[0].detection).toHaveProperty('hasFrame');
      expect(rows[0].passage.sightings[0]).toMatchObject({
        hasCrop: true,
        hasFrame: false,
      });
      expectNoImageLeak(response.body);
    });

    it('GET /detections/pending: detección embebida con flags y sin imágenes', async () => {
      const response = await get('/pending', 'conserje-a').expect(200);
      const rows = response.body as Array<{
        detection: Record<string, unknown>;
      }>;

      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0].detection).toHaveProperty('hasCrop');
      expectNoImageLeak(response.body);
    });
  });
});
