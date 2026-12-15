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
      'renewed',
      'visitorToken',
    ]);
    expect(response.renewed).toBe(false);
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

  describe('renovación conservando el visitorId', () => {
    const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
    const OTHER_ACCESS_TOKEN = 'ZyXwVuTsRqPoNmLkJiHgFe';

    function visitorIdOf(token: string): string | undefined {
      return tokens.verify(token)?.visitorId;
    }

    it('cada apertura sin token vigente genera un visitorId nuevo', async () => {
      const first = await service.open(ACCESS_TOKEN, IP);
      const second = await service.open(ACCESS_TOKEN, IP);

      expect(visitorIdOf(first.visitorToken)).not.toBe(
        visitorIdOf(second.visitorToken),
      );
      expect(second.renewed).toBe(false);
    });

    it('con el token vigente del MISMO acceso: token nuevo, mismo visitorId, vencimiento renovado', async () => {
      const first = await service.open(ACCESS_TOKEN, IP);

      const renewed = await service.open(ACCESS_TOKEN, IP, first.visitorToken);

      expect(renewed.renewed).toBe(true);
      expect(visitorIdOf(renewed.visitorToken)).toBe(
        visitorIdOf(first.visitorToken),
      );
      expect(new Date(renewed.expiresAt).getTime()).toBeGreaterThanOrEqual(
        new Date(first.expiresAt).getTime(),
      );
    });

    it('token vencido -> sesión nueva con otro visitorId (sin error ni pista del motivo)', async () => {
      const expired = tokens.issue(
        { hubId: `vk-${ORG}`, organizationId: ORG, accessToken: ACCESS_TOKEN },
        Date.now() - VISITOR_SESSION_TTL_MS - 5_000,
      );

      const response = await service.open(ACCESS_TOKEN, IP, expired.token);

      expect(response.renewed).toBe(false);
      expect(visitorIdOf(response.visitorToken)).not.toBe(expired.visitorId);
    });

    it.each([
      ['basura', 'basura'],
      [
        'un visitorId en claro (no es un token firmado)',
        'AAAAAAAAAAAAAAAAAAAAAA',
      ],
      ['demasiado largo', 'vt1.' + 'a'.repeat(2000) + '.b'],
    ])(
      'token %s -> sesión nueva, nunca el id que pide el cliente',
      async (_label, raw) => {
        const response = await service.open(ACCESS_TOKEN, IP, raw);

        expect(response.renewed).toBe(false);
        expect(visitorIdOf(response.visitorToken)).not.toBe(
          'AAAAAAAAAAAAAAAAAAAAAA',
        );
      },
    );

    it('token firmado con otra clave -> no se acepta su visitorId', async () => {
      const foreign = new VisitorSessionTokens(
        new ConfigService({ BETTER_AUTH_SECRET: 'y'.repeat(48) }),
      ).issue({
        hubId: `vk-${ORG}`,
        organizationId: ORG,
        accessToken: ACCESS_TOKEN,
      });

      const response = await service.open(ACCESS_TOKEN, IP, foreign.token);

      expect(response.renewed).toBe(false);
      expect(visitorIdOf(response.visitorToken)).not.toBe(foreign.visitorId);
    });

    it('token de OTRO condominio -> no se traslada su visitorId', async () => {
      const other = tokens.issue({
        hubId: `vk-${OTHER_ORG}`,
        organizationId: OTHER_ORG,
        accessToken: OTHER_ACCESS_TOKEN,
      });

      const response = await service.open(ACCESS_TOKEN, IP, other.token);

      expect(response.renewed).toBe(false);
      expect(visitorIdOf(response.visitorToken)).not.toBe(other.visitorId);
    });

    it('token emitido con el afiche ANTERIOR (rotado) -> no se renueva', async () => {
      const beforeRotation = tokens.issue({
        hubId: `vk-${ORG}`,
        organizationId: ORG,
        accessToken: OTHER_ACCESS_TOKEN,
      });

      const response = await service.open(
        ACCESS_TOKEN,
        IP,
        beforeRotation.token,
      );

      expect(response.renewed).toBe(false);
      expect(visitorIdOf(response.visitorToken)).not.toBe(
        beforeRotation.visitorId,
      );
    });

    it('con el acceso desconocido, un token vigente no evita el 404 ni el conteo del fallo', async () => {
      const first = await service.open(ACCESS_TOKEN, IP);

      await expect(
        service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP, first.visitorToken),
      ).rejects.toThrow(NotFoundException);
    });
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

  it('tras el máximo de fallos la IP recibe 429 para tokens DESCONOCIDOS, pero el token válido sigue abriendo sesión (CGNAT)', async () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
      await expect(service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP)).rejects.toThrow(
        NotFoundException,
      );
    }

    const blocked = await service
      .open('ZzYyXxWwVvUuTtSsRrQqPp', IP)
      .catch((error: unknown) => error);
    expect(blocked).toBeInstanceOf(HttpException);
    expect((blocked as HttpException).getStatus()).toBe(429);
    // Whoever brings the valid token is never locked out by others' garbage.
    await expect(service.open(ACCESS_TOKEN, IP)).resolves.toMatchObject({
      condominium: { name: 'Condominio San Lorenzo' },
    });
    await expect(
      service.open(ACCESS_TOKEN, '198.51.100.9'),
    ).resolves.toBeDefined();
  });

  it('bloqueada, la IP sigue consultando el hub (misma ruta de código: tiempos similares) y un token deshabilitado también recibe 429', async () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
      await service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP).catch(() => undefined);
    }
    findOne.mockClear();
    hubs = [makeHub({ active: false })];

    const disabled = await service
      .open(ACCESS_TOKEN, IP)
      .catch((error: unknown) => error);

    expect(findOne).toHaveBeenCalledTimes(1);
    expect((disabled as HttpException).getStatus()).toBe(429);
  });

  it('un acierto NO perdona los fallos previos de la IP: los desconocidos siguen bloqueados', async () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
      await service.open('ZzYyXxWwVvUuTtSsRrQqPp', IP).catch(() => undefined);
      await service.open(ACCESS_TOKEN, IP);
    }

    const blocked = await service
      .open('ZzYyXxWwVvUuTtSsRrQqPp', IP)
      .catch((error: unknown) => error);
    expect((blocked as HttpException).getStatus()).toBe(429);
    // Blocked attempts do not extend the block.
    expect(limiter.size()).toBe(1);
  });
});
