import {
  type ExecutionContext,
  ForbiddenException,
  type HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Repository } from 'typeorm';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import { AllowVisitorSessions } from './allow-visitor-sessions.decorator';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import {
  VISITOR_SESSION_MAX_FAILURES_PER_IP,
  VisitorSessionFailureLimiter,
} from './visitor-session-failure-limiter';
import { VisitorSessionGuard } from './visitor-session.guard';
import { VisitorSessionTokens } from './visitor-session-tokens';

class AllowedController {
  @AllowVisitorSessions()
  allowed(): void {}

  notMarked(): void {}
}

describe('VisitorSessionGuard', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const HUB_ID = `vk-${ORG}`;
  const ACCESS_TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';

  let tokens: VisitorSessionTokens;
  let cache: VirtualHubStateCache;
  let hub: Partial<Hub> | null;
  let findOne: jest.Mock;
  let guard: VisitorSessionGuard;
  let failureLimiter: VisitorSessionFailureLimiter;

  interface FakeRequest {
    headers: Record<string, string>;
    ip?: string;
    hub?: unknown;
    tenantContext?: unknown;
    visitor?: unknown;
  }

  function contextFor(
    request: FakeRequest,
    // eslint-disable-next-line @typescript-eslint/unbound-method -- only the decorator metadata of the handler is read, never called
    handler: () => void = AllowedController.prototype.allowed,
  ): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => handler,
      getClass: () => AllowedController,
    } as unknown as ExecutionContext;
  }

  function requestWith(token: string | undefined): FakeRequest {
    return { headers: token === undefined ? {} : { 'x-visitor-token': token } };
  }

  function freshToken(): string {
    return tokens.issue({
      hubId: HUB_ID,
      organizationId: ORG,
      accessToken: ACCESS_TOKEN,
    }).token;
  }

  beforeEach(() => {
    tokens = new VisitorSessionTokens(
      new ConfigService({ BETTER_AUTH_SECRET: 'x'.repeat(48) }),
    );
    cache = new VirtualHubStateCache();
    hub = {
      hubId: HUB_ID,
      type: HubType.VIRTUAL_KIOSK,
      organizationId: ORG,
      active: true,
      publicAccessToken: ACCESS_TOKEN,
    };
    findOne = jest.fn(() => Promise.resolve(hub));
    failureLimiter = new VisitorSessionFailureLimiter();
    guard = new VisitorSessionGuard(
      { findOne } as unknown as Repository<Hub>,
      tokens,
      cache,
      new Reflector(),
      failureLimiter,
    );
  });

  it('sesión válida en una ruta marcada: puebla hub, tenantContext y visitor', async () => {
    const request = requestWith(freshToken());

    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);

    expect(request.hub).toEqual({
      hubId: HUB_ID,
      type: HubType.VIRTUAL_KIOSK,
      organizationId: ORG,
    });
    expect(request.tenantContext).toEqual({
      organizationId: ORG,
      isSuperAdmin: false,
    });
    expect(request.visitor).toEqual({
      visitorId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) as string,
    });
  });

  it('DENEGAR POR DEFECTO: ruta sin @AllowVisitorSessions -> 403', async () => {
    await expect(
      guard.canActivate(
        contextFor(
          requestWith(freshToken()),
          // eslint-disable-next-line @typescript-eslint/unbound-method -- only the decorator metadata of the handler is read, never called
          AllowedController.prototype.notMarked,
        ),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('sin header, token vacío o manipulado -> 401 (sin consultar la BD)', async () => {
    for (const value of [undefined, '', 'basura', `${freshToken()}x`]) {
      await expect(
        guard.canActivate(contextFor(requestWith(value))),
      ).rejects.toThrow(UnauthorizedException);
    }
    expect(findOne).not.toHaveBeenCalled();
  });

  it('token expirado -> 401', async () => {
    const expired = tokens.issue(
      { hubId: HUB_ID, organizationId: ORG, accessToken: ACCESS_TOKEN },
      Date.now() - 60 * 60_000,
    ).token;

    await expect(
      guard.canActivate(contextFor(requestWith(expired))),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('fingerprint viejo tras rotar el token -> 401', async () => {
    const token = freshToken();
    await guard.canActivate(contextFor(requestWith(token)));

    hub = { ...hub, publicAccessToken: 'ZzYyXxWwVvUuTtSsRrQqPp' };
    cache.invalidate(HUB_ID);

    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
    // El token de la sesión nueva sí entra.
    const fresh = tokens.issue({
      hubId: HUB_ID,
      organizationId: ORG,
      accessToken: 'ZzYyXxWwVvUuTtSsRrQqPp',
    }).token;
    await expect(
      guard.canActivate(contextFor(requestWith(fresh))),
    ).resolves.toBe(true);
  });

  it('hub deshabilitado -> 401', async () => {
    const token = freshToken();
    hub = { ...hub, active: false };

    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('hub sin token público (deshabilitado y borrado) -> 401', async () => {
    const token = freshToken();
    hub = { ...hub, publicAccessToken: null };

    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
  });

  it.each([HubType.PHYSICAL_HUB, HubType.WEB_KIOSK])(
    'hub de otro tipo (%s) -> 401: un token firmado no convierte un dispositivo en visitante',
    async (type) => {
      const token = freshToken();
      hub = { ...hub, type };

      await expect(
        guard.canActivate(contextFor(requestWith(token))),
      ).rejects.toThrow(UnauthorizedException);
    },
  );

  it('hub movido a otro condominio -> 401', async () => {
    const token = freshToken();
    hub = { ...hub, organizationId: '22222222-2222-4222-8222-222222222222' };

    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('hub inexistente -> 401', async () => {
    const token = freshToken();
    hub = null;

    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('usa la caché: una segunda request no consulta la BD', async () => {
    const token = freshToken();
    await guard.canActivate(contextFor(requestWith(token)));
    await guard.canActivate(contextFor(requestWith(token)));

    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it('la invalidación explícita corta de inmediato (sin esperar el TTL)', async () => {
    const token = freshToken();
    await guard.canActivate(contextFor(requestWith(token)));

    hub = { ...hub, active: false };
    cache.invalidate(HUB_ID);

    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
    expect(findOne).toHaveBeenCalledTimes(2);
  });

  it('una lectura en vuelo durante una invalidación no repuebla la caché con datos viejos', async () => {
    const token = freshToken();
    const stale = { ...hub };
    findOne.mockImplementationOnce(async () => {
      // El administrador deshabilita mientras la lectura está en curso.
      hub = { ...hub, active: false };
      cache.invalidate(HUB_ID);
      return Promise.resolve(stale);
    });

    // La request en vuelo todavía ve el estado que leyó...
    await guard.canActivate(contextFor(requestWith(token)));
    // ...pero la siguiente va a la BD y ve el corte.
    await expect(
      guard.canActivate(contextFor(requestWith(token))),
    ).rejects.toThrow(UnauthorizedException);
  });

  describe('fallos por IP (token inválido por HTTP)', () => {
    const IP = '203.0.113.7';

    function from(token: string, ip = IP): ExecutionContext {
      return contextFor({
        ...requestWith(token),
        ip,
      });
    }

    /** A token signed by this server for a poster that was later rotated. */
    function rotatedToken(): string {
      return tokens.issue({
        hubId: HUB_ID,
        organizationId: ORG,
        accessToken: 'AficheAnteriorRotado00',
      }).token;
    }

    async function statusOf(context: ExecutionContext): Promise<number> {
      try {
        await guard.canActivate(context);
        return 200;
      } catch (error) {
        return (error as HttpException).getStatus();
      }
    }

    it(`tras ${VISITOR_SESSION_MAX_FAILURES_PER_IP} tokens inválidos de una IP, los siguientes reciben 429 en vez de 401`, async () => {
      const stale = rotatedToken();
      const statuses: number[] = [];
      for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP + 3; i += 1) {
        statuses.push(await statusOf(from(i % 2 ? stale : 'basura')));
      }

      expect(statuses.slice(0, VISITOR_SESSION_MAX_FAILURES_PER_IP)).toEqual(
        Array(VISITOR_SESSION_MAX_FAILURES_PER_IP).fill(401),
      );
      expect(statuses.slice(VISITOR_SESSION_MAX_FAILURES_PER_IP)).toEqual([
        429, 429, 429,
      ]);
    });

    it('una sesión VÁLIDA nunca queda bloqueada por los fallos de su IP (CGNAT)', async () => {
      for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP + 5; i += 1) {
        await statusOf(from('basura'));
      }

      await expect(guard.canActivate(from(freshToken()))).resolves.toBe(true);
    });

    it('otra IP no hereda el bloqueo, y sigue recibiendo 401', async () => {
      for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
        await statusOf(from('basura'));
      }

      expect(await statusOf(from('basura', '198.51.100.9'))).toBe(401);
    });

    it('insistir estando bloqueado no alarga el bloqueo', async () => {
      const record = jest.spyOn(failureLimiter, 'recordFailure');
      for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP + 10; i += 1) {
        await statusOf(from('basura'));
      }

      expect(record).toHaveBeenCalledTimes(VISITOR_SESSION_MAX_FAILURES_PER_IP);
    });

    it('un 403 por ruta no permitida con sesión válida no cuenta como fallo', async () => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- only the handler metadata is read
      const plain = AllowedController.prototype.notMarked;
      for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP + 2; i += 1) {
        await guard
          .canActivate(
            contextFor({ ...requestWith(freshToken()), ip: IP }, plain),
          )
          .catch(() => undefined);
      }

      expect(failureLimiter.isBlocked(IP)).toBe(false);
    });

    it('un token firmado de un afiche rotado no escribe un warn por petición (debug)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
      const stale = rotatedToken();

      for (let i = 0; i < 5; i += 1) {
        await statusOf(from(stale));
      }

      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalled();
      warn.mockRestore();
      debug.mockRestore();
    });
  });
});
