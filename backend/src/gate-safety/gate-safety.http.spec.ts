import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Request } from 'express';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import {
  ServiceApiKeyGuard,
  type ServiceKeyRequest,
} from '../auth/guards/service-api-key.guard';
import { VigiliaThrottlerGuard } from '../common/rate-limit/vigilia-throttler.guard';
import { Camera } from '../cameras/entities/camera.entity';
import { DataSource } from 'typeorm';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { User } from '../users/entities/user.entity';
import { GateSafetyController } from './gate-safety.controller';
import { GateSafetyService } from './gate-safety.service';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_NO_ZONE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const SQUARE = [
  { x: 0.1, y: 0.1 },
  { x: 0.5, y: 0.1 },
  { x: 0.5, y: 0.6 },
  { x: 0.1, y: 0.6 },
];

const CAMERAS = [
  {
    id: CAM_A,
    organizationId: ORG_A,
    mountPath: 'acceso-hd',
    active: true,
    enableGuardian: true,
    guardianZones: [{ points: SQUARE, type: 'gate-safety' }],
  },
  {
    id: CAM_B,
    organizationId: ORG_B,
    mountPath: 'porton-b',
    active: true,
    enableGuardian: true,
    guardianZones: [{ points: SQUARE, type: 'gate-safety' }],
  },
  {
    id: CAM_NO_ZONE,
    organizationId: ORG_A,
    mountPath: 'estacionamiento',
    active: true,
    enableGuardian: true,
    guardianZones: [{ points: SQUARE, type: 'intrusion' }],
  },
] as unknown as Camera[];

/** Pone `req.serviceKey` desde `x-test-org` (el guard real tiene su propio spec). */
@Injectable()
class FakeServiceKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<Request & ServiceKeyRequest>();
    const organizationId = req.headers['x-test-org'];
    if (typeof organizationId !== 'string') return false;
    req.serviceKey = { keyId: 'key-1', organizationId, ownerUserId: 'owner' };
    return true;
  }
}

describe('POST /gate-safety/presence (HTTP, ValidationPipe de main.ts)', () => {
  let app: INestApplication;
  let service: GateSafetyService;

  beforeEach(async () => {
    const cameras = {
      find: jest.fn(({ where }: { where: { organizationId: string } }) =>
        Promise.resolve(
          CAMERAS.filter((c) => c.organizationId === where.organizationId),
        ),
      ),
      findOne: jest.fn(({ where }: { where: Array<Partial<Camera>> }) =>
        Promise.resolve(
          CAMERAS.find((c) =>
            where.some(
              (w) =>
                (w.id === undefined || w.id === c.id) &&
                (w.mountPath === undefined || w.mountPath === c.mountPath) &&
                w.organizationId === c.organizationId,
            ),
          ) ?? null,
        ),
      ),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [GateSafetyController],
      providers: [
        GateSafetyService,
        TenantContextService,
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: DataSource, useValue: { query: jest.fn() } },
        { provide: getRepositoryToken(User), useValue: {} },
        {
          provide: OrganizationMembershipService,
          useValue: { getOrganizationIdForUser: jest.fn() },
        },
        { provide: getRepositoryToken(Camera), useValue: cameras },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ServiceApiKeyGuard)
      .useClass(FakeServiceKeyGuard)
      .overrideGuard(VigiliaThrottlerGuard)
      .useValue({ canActivate: () => true })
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
    await app.init();
    service = moduleRef.get(GateSafetyService);
  });

  afterEach(async () => {
    await app?.close();
  });

  const post = (body: unknown, org: string | null = ORG_A) => {
    const req = request(app.getHttpServer() as HttpServer).post(
      '/api/v1/gate-safety/presence',
    );
    return (org ? req.set('x-test-org', org) : req).send(body as object);
  };

  const body = (overrides: Record<string, unknown> = {}) => ({
    cameraId: CAM_A,
    occupied: true,
    observedAt: Date.now(),
    ...overrides,
  });

  it('200 { accepted: true } y la señal queda guardada', async () => {
    const res = await post(body()).expect(200);
    expect(res.body).toEqual({ accepted: true });
    await expect(service.status(ORG_A)).resolves.toBe('occupied');
  });

  it('sin API key válida: se rechaza (403 del guard) y no guarda nada', async () => {
    await post(body(), null).expect(403);
    await expect(service.status(ORG_A)).resolves.toBe('no-signal');
  });

  it('cámara de otro condominio: 403 y no toca la señal del dueño', async () => {
    await post(body({ cameraId: CAM_B })).expect(403);
    await expect(service.status(ORG_B)).resolves.toBe('no-signal');
  });

  it('cámara propia sin zona gate-safety: 200 { accepted: false }', async () => {
    const res = await post(body({ cameraId: CAM_NO_ZONE })).expect(200);
    expect(res.body).toEqual({ accepted: false });
  });

  it('el condominio sale de la key: un organizationId en el body es una clave desconocida (400)', async () => {
    await post(body({ organizationId: ORG_B })).expect(400);
  });

  it.each([
    ['occupied no booleano', { occupied: 'yes' }],
    ['occupied ausente', { occupied: undefined }],
    ['observedAt no entero', { observedAt: 1.5 }],
    ['observedAt negativo', { observedAt: -1 }],
    ['observedAt absurdo', { observedAt: 9e15 }],
    ['cameraId vacío', { cameraId: '' }],
    ['cameraId enorme', { cameraId: 'x'.repeat(500) }],
    ['cameraId no string', { cameraId: 42 }],
  ])('400: %s', async (_label, overrides) => {
    await post(body(overrides)).expect(400);
  });
});
