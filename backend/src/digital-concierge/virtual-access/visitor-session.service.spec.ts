import { HttpException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import {
  VISITOR_SESSION_MAX_FAILURES_PER_IP,
  VisitorSessionFailureLimiter,
} from './visitor-session-failure-limiter';
import {
  VISITOR_ACCESS_UNAVAILABLE_MESSAGE,
  VisitorSessionService,
} from './visitor-session.service';
import {
  VISITOR_SESSION_TTL_MS,
  VisitorSessionTokens,
} from './visitor-session-tokens';

describe('VisitorSessionService', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const ACCESS_TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';
  const IP = '203.0.113.7';

  let hubs: Hub[];
  let findOne: jest.Mock;
  let query: jest.Mock;
  let tokens: VisitorSessionTokens;
  let limiter: VisitorSessionFailureLimiter;
  let service: VisitorSessionService;

  function makeHub(overrides: Partial<Hub> = {}): Hub {
    return {
      hubId: `vk-${ORG}`,
      type: HubType.VIRTUAL_KIOSK,
      organizationId: ORG,
      active: true,
      publicAccessToken: ACCESS_TOKEN,
      ...overrides,
    } as Hub;
  }

  beforeEach(() => {
    hubs = [makeHub()];
    findOne = jest.fn(
      ({
        where,
      }: {
        where: { publicAccessToken: string; type: HubType; active: boolean };
      }) =>
        Promise.resolve(
          hubs.find(
            (hub) =>
              hub.publicAccessToken === where.publicAccessToken &&
              hub.type === where.type &&
              hub.active === where.active,
          ) ?? null,
        ),
    );
    query = jest.fn().mockResolvedValue([{ name: 'Condominio San Lorenzo' }]);
    tokens = new VisitorSessionTokens(
      new ConfigService({ BETTER_AUTH_SECRET: 'x'.repeat(48) }),
    );
    limiter = new VisitorSessionFailureLimiter();
    service = new VisitorSessionService(
      { findOne } as unknown as Repository<Hub>,
      { query } as unknown as DataSource,
      tokens,
      limiter,
    );
  });

  afterEach(() => {
    limiter.onModuleDestroy();
  });

  it('token válido -> sesión de 20 min y SOLO el nombre del condominio', async () => {
    const response = await service.open(ACCESS_TOKEN, IP);

    expect(Object.keys(response).sort()).toEqual([
      'condominium',
      'expiresAt',
      'visitorToken',
    ]);
    expect(response.condominium).toEqual({ name: 'Condominio San Lorenzo' });
    const claims = tokens.verify(response.visitorToken);
    expect(claims).toMatchObject({
      hubId: `vk-${ORG}`,
      organizationId: ORG,
      tokenFingerprint: tokens.fingerprintOf(ACCESS_TOKEN),
    });
    const ttl = new Date(response.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(VISITOR_SESSION_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(VISITOR_SESSION_TTL_MS);
    expect(JSON.stringify(response)).not.toContain(ACCESS_TOKEN);
  });

  it.each([
    ['desconocido', 'ZzYyXxWwVvUuTtSsRrQqPp'],
    ['mal formado (corto)', 'abc'],
    ['mal formado (largo)', 'a'.repeat(100)],
    ['con caracteres raros', 'AbCdEfGhIjKlMnOpQr<>Uv'],
    ['vacío', ''],
  ])('token %s -> 404 genérico', async (_label, accessToken) => {
    await expect(service.open(accessToken, IP)).rejects.toThrow(
      new NotFoundException(VISITOR_ACCESS_UNAVAILABLE_MESSAGE),
    );
  });

  it('token deshabilitado -> el MISMO 404 que uno desconocido (sin oráculo)', async () => {
    hubs = [makeHub({ active: false })];
    const disabled = await service
      .open(ACCESS_TOKEN, IP)
      .catch((error: unknown) => error);
    const unknown = await service
      .open('ZzYyXxWwVvUuTtSsRrQqPp', IP)
      .catch((error: unknown) => error);

    expect(disabled).toBeInstanceOf(NotFoundException);
    expect((disabled as NotFoundException).getResponse()).toEqual(
      (unknown as NotFoundException).getResponse(),
    );
  });

  it('hub de otro tipo con ese token -> 404 (solo cuenta virtual-kiosk)', async () => {
    hubs = [makeHub({ type: HubType.WEB_KIOSK })];

    await expect(service.open(ACCESS_TOKEN, IP)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('sin nombre de condominio -> 404 (no emite sesión sin condominio)', async () => {
    query.mockResolvedValue([]);

    await expect(service.open(ACCESS_TOKEN, IP)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('tras el máximo de fallos la IP recibe 429 incluso con un token válido', async () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
      await expect(service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP)).rejects.toThrow(
        NotFoundException,
      );
    }

    const blocked = await service
      .open(ACCESS_TOKEN, IP)
      .catch((error: unknown) => error);
    expect(blocked).toBeInstanceOf(HttpException);
    expect((blocked as HttpException).getStatus()).toBe(429);
    // Otra IP no se ve afectada.
    await expect(
      service.open(ACCESS_TOKEN, '198.51.100.9'),
    ).resolves.toBeDefined();
  });

  it('un acierto NO perdona los fallos previos de la IP', async () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP - 1; i += 1) {
      await service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP).catch(() => undefined);
      await service.open(ACCESS_TOKEN, IP);
    }
    await service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP).catch(() => undefined);

    await expect(service.open(ACCESS_TOKEN, IP)).rejects.toThrow(HttpException);
  });
});
