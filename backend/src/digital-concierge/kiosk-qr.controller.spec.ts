import {
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  type NestInterceptor,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../auth/auth.guard';
import { hashPassword } from '../auth/utils/auth.util';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { Hub, HubType } from '../hub/entities/hub.entity';
import { HubAuthGuard } from '../hub/guards/hub-auth.guard';
import { HubAuthFailureLimiter } from '../hub/hub-auth-failure-limiter';
import { HubCredentialCache } from '../hub/hub-credential-cache';
import { KioskQrController } from './kiosk-qr.controller';
import { ConciergeAuthGuard } from './guards/concierge-auth.guard';
import { KioskQrService } from './services/kiosk-qr.service';
import { VirtualHubStateCache } from './virtual-access/virtual-hub-state-cache';
import { VisitorSessionFailureLimiter } from './virtual-access/visitor-session-failure-limiter';
import { VisitorSessionGuard } from './virtual-access/visitor-session.guard';
import { VisitorSessionTokens } from './virtual-access/visitor-session-tokens';

/**
 * Contrato HTTP de `POST /concierge/qr/redeem` con el `HubAuthGuard`, el
 * `ValidationPipe` global y el `VigiliaThrottlerGuard` REALES; el servicio
 * está mockeado (su lógica se prueba en `kiosk-qr.service.spec.ts`).
 */
describe('POST /concierge/qr/redeem', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const HUB_SECRET = 'secret-del-kiosko';
  const VALID_QR = 'AbC123xyz789';
  const URL = '/api/v1/concierge/qr/redeem';

  let app: INestApplication<App>;
  let hubs: Record<string, Hub>;
  let redeem: jest.Mock;
  let secretHash: string;
  let tokens: VisitorSessionTokens;
  let stateCache: VirtualHubStateCache;

  const ACCESS_TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';

  /** Sesión de visitante emitida para el kiosco virtual `vk-1`. */
  function visitorHeaders(
    accessToken = ACCESS_TOKEN,
    hubId = 'vk-1',
  ): Record<string, string> {
    const { token } = tokens.issue({
      hubId,
      organizationId: ORG,
      accessToken,
    });
    return { 'X-Visitor-Token': token };
  }

  /** Réplica de `TenantInterceptor`: solo puebla si el guard no lo hizo. */
  class FakeTenantInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler) {
      const req = context
        .switchToHttp()
        .getRequest<{ tenantContext?: TenantContext }>();
      req.tenantContext ??= { organizationId: null, isSuperAdmin: false };
      return next.handle();
    }
  }

  function asHub(hubId: string): Record<string, string> {
    return { 'X-Hub-Id': hubId, 'X-Hub-Secret': HUB_SECRET };
  }

  function post(headers: Record<string, string>, body: object) {
    return request(app.getHttpServer()).post(URL).set(headers).send(body);
  }

  beforeAll(async () => {
    secretHash = await hashPassword(HUB_SECRET);
  });

  beforeEach(async () => {
    const base = { secretHash, active: true };
    hubs = {
      'kiosk-1': {
        ...base,
        hubId: 'kiosk-1',
        type: HubType.WEB_KIOSK,
        organizationId: ORG,
      } as Hub,
      'kiosk-sin-org': {
        ...base,
        hubId: 'kiosk-sin-org',
        type: HubType.WEB_KIOSK,
        organizationId: null,
      } as Hub,
      'hub-fisico-1': {
        ...base,
        hubId: 'hub-fisico-1',
        type: HubType.PHYSICAL_HUB,
        organizationId: ORG,
      } as Hub,
      'vk-1': {
        hubId: 'vk-1',
        type: HubType.VIRTUAL_KIOSK,
        organizationId: ORG,
        secretHash: null,
        active: true,
        publicAccessToken: ACCESS_TOKEN,
      } as Hub,
    };
    tokens = new VisitorSessionTokens(
      new ConfigService({ BETTER_AUTH_SECRET: 'x'.repeat(48) }),
    );
    stateCache = new VirtualHubStateCache();
    redeem = jest.fn().mockResolvedValue({
      status: 'granted',
      access: 'pedestrian',
      doorOpened: true,
    });

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [KioskQrController],
      providers: [
        ConciergeAuthGuard,
        HubAuthGuard,
        VisitorSessionGuard,
        VisitorSessionFailureLimiter,
        HubAuthFailureLimiter,
        HubCredentialCache,
        { provide: VisitorSessionTokens, useValue: tokens },
        { provide: VirtualHubStateCache, useValue: stateCache },
        {
          // Sesión humana: sin cookie válida -> 401 (como el AuthGuard real).
          provide: AuthGuard,
          useValue: {
            canActivate: () => {
              throw new UnauthorizedException();
            },
          },
        },
        { provide: KioskQrService, useValue: { redeem } },
        {
          provide: getRepositoryToken(Hub),
          useValue: {
            findOne: jest.fn(({ where }: { where: { hubId: string } }) => {
              const hub = hubs[where.hubId];
              return Promise.resolve(hub?.active ? hub : null);
            }),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalInterceptors(new FakeTenantInterceptor());
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('kiosko válido -> 200 con la respuesta del servicio y el hub/condominio autenticados', async () => {
    const response = await post(asHub('kiosk-1'), { qrCode: VALID_QR }).expect(
      200,
    );

    expect(response.body).toEqual({
      status: 'granted',
      access: 'pedestrian',
      doorOpened: true,
    });
    expect(redeem).toHaveBeenCalledWith(
      { hubId: 'kiosk-1', organizationId: ORG },
      VALID_QR,
      'camera',
    );
  });

  it('source typed se pasa al servicio; sin source es camera', async () => {
    await post(asHub('kiosk-1'), { qrCode: VALID_QR, source: 'typed' }).expect(
      200,
    );
    expect(redeem).toHaveBeenLastCalledWith(
      { hubId: 'kiosk-1', organizationId: ORG },
      VALID_QR,
      'typed',
    );
  });

  it('pausa del código escrito -> 200 con too_many_attempts y retryAfterSeconds', async () => {
    redeem.mockResolvedValue({
      status: 'denied',
      reason: 'too_many_attempts',
      retryAfterSeconds: 42,
    });

    const response = await post(asHub('kiosk-1'), {
      qrCode: VALID_QR,
      source: 'typed',
    }).expect(200);

    expect(response.body).toEqual({
      status: 'denied',
      reason: 'too_many_attempts',
      retryAfterSeconds: 42,
    });
  });

  it('código corto con guion -> 200', async () => {
    await post(asHub('kiosk-1'), { qrCode: 'K7M2-X9PQ' }).expect(200);
    expect(redeem).toHaveBeenLastCalledWith(
      expect.anything(),
      'K7M2-X9PQ',
      'camera',
    );
  });

  it('denegado -> 200 con { status: denied, reason } (no un 4xx)', async () => {
    redeem.mockResolvedValue({ status: 'denied', reason: 'already_inside' });

    const response = await post(asHub('kiosk-1'), { qrCode: VALID_QR }).expect(
      200,
    );

    expect(response.body).toEqual({
      status: 'denied',
      reason: 'already_inside',
    });
  });

  it('sin credencial de hub -> 401 sin llamar al servicio', async () => {
    await post({}, { qrCode: VALID_QR }).expect(401);
    expect(redeem).not.toHaveBeenCalled();
  });

  it('secret inválido -> 401 sin llamar al servicio', async () => {
    await post(
      { 'X-Hub-Id': 'kiosk-1', 'X-Hub-Secret': 'otro' },
      { qrCode: VALID_QR },
    ).expect(401);
    expect(redeem).not.toHaveBeenCalled();
  });

  it('sesión humana (cookie) sin credencial de hub -> 401', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .set({ Cookie: 'session=conserje-1' })
      .send({ qrCode: VALID_QR })
      .expect(401);
    expect(redeem).not.toHaveBeenCalled();
  });

  it('hub físico -> 403 sin llamar al servicio', async () => {
    await post(asHub('hub-fisico-1'), { qrCode: VALID_QR }).expect(403);
    expect(redeem).not.toHaveBeenCalled();
  });

  it('kiosko sin condominio -> 403 sin llamar al servicio', async () => {
    await post(asHub('kiosk-sin-org'), { qrCode: VALID_QR }).expect(403);
    expect(redeem).not.toHaveBeenCalled();
  });

  describe('validación del DTO -> 400', () => {
    it.each([
      ['ausente', {}],
      ['vacío', { qrCode: '' }],
      ['corto (7)', { qrCode: 'abcdefg' }],
      ['largo (65)', { qrCode: 'a'.repeat(65) }],
      ['con espacios', { qrCode: 'abcd efgh1' }],
      ['source desconocido', { qrCode: VALID_QR, source: 'voice' }],
      ['no alfanumérico', { qrCode: 'abcdefgh%1' }],
      ['número', { qrCode: 12345678 }],
      ['campo extra', { qrCode: VALID_QR, otro: 'x' }],
    ])('qrCode %s', async (_label, body) => {
      await post(asHub('kiosk-1'), body).expect(400);
      expect(redeem).not.toHaveBeenCalled();
    });

    it.each([8, 64])('longitud límite %i -> 200', async (length) => {
      await post(asHub('kiosk-1'), { qrCode: 'A'.repeat(length) }).expect(200);
    });
  });

  it('rate limit: el undécimo canje del mismo hub en un minuto -> 429', async () => {
    for (let i = 0; i < 10; i += 1) {
      await post(asHub('kiosk-1'), { qrCode: VALID_QR }).expect(200);
    }
    await post(asHub('kiosk-1'), { qrCode: VALID_QR }).expect(429);
  });

  describe('sesión de visitante (kiosco virtual)', () => {
    it('sesión válida -> 200 y el servicio recibe hub virtual + visitorId + IP', async () => {
      const response = await post(visitorHeaders(), {
        qrCode: 'K7M2-X9PQ',
      }).expect(200);

      expect(response.body).toEqual({
        status: 'granted',
        access: 'pedestrian',
        doorOpened: true,
      });
      expect(redeem).toHaveBeenCalledWith(
        {
          hubId: 'vk-1',
          organizationId: ORG,
          virtual: {
            visitorId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) as string,
            clientIp: expect.any(String) as string,
          },
        },
        'K7M2-X9PQ',
        'typed',
      );
    });

    it('acepta también un qrCode largo (misma credencial)', async () => {
      await post(visitorHeaders(), { qrCode: VALID_QR }).expect(200);
      expect(redeem).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['basura', { 'X-Visitor-Token': 'no-es-un-token' }],
      ['vacío', { 'X-Visitor-Token': '' }],
    ])('token %s -> 401 sin llamar al servicio', async (_label, headers) => {
      await post(headers, { qrCode: VALID_QR }).expect(401);
      expect(redeem).not.toHaveBeenCalled();
    });

    it('token rotado (huella vieja) -> 401', async () => {
      const headers = visitorHeaders();
      hubs['vk-1'].publicAccessToken = 'ZzYyXxWwVvUuTtSsRrQqPp';
      stateCache.invalidate('vk-1');

      await post(headers, { qrCode: VALID_QR }).expect(401);
      expect(redeem).not.toHaveBeenCalled();
    });

    it('kiosco deshabilitado -> 401', async () => {
      const headers = visitorHeaders();
      hubs['vk-1'].active = false;
      stateCache.invalidate('vk-1');

      await post(headers, { qrCode: VALID_QR }).expect(401);
      expect(redeem).not.toHaveBeenCalled();
    });

    it('un kiosco virtual NO se autentica por X-Hub-Secret (aunque tuviera hash)', async () => {
      hubs['vk-1'].secretHash = secretHash;

      await post(asHub('vk-1'), { qrCode: VALID_QR }).expect(401);
      expect(redeem).not.toHaveBeenCalled();
    });

    it('rate limit por IP: el undécimo canje -> 429', async () => {
      for (let i = 0; i < 10; i += 1) {
        await post(visitorHeaders(), { qrCode: VALID_QR }).expect(200);
      }
      await post(visitorHeaders(), { qrCode: VALID_QR }).expect(429);
    });
  });
});
