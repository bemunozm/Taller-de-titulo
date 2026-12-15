import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Repository } from 'typeorm';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import { HubAuthFailureLimiter } from '../../hub/hub-auth-failure-limiter';
import { LIVE_VOICE_EVENT, type LiveVoiceEvent } from '../dto/live-voice.dto';
import {
  VISITOR_SOCKET_MAX_FAILURES_PER_IP,
  VISITOR_SOCKET_MAX_PER_HUB,
  VISITOR_SOCKET_MAX_PER_IP,
  VISITOR_SOCKET_MAX_PER_VISITOR,
} from './virtual-call-limits';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import {
  VISITOR_WS_UNAUTHORIZED_ERROR,
  type VisitorEventTarget,
  VisitorGateway,
  type VisitorNamespace,
  type VisitorSocket,
} from './visitor.gateway';
import { VisitorSessionGuard } from './visitor-session.guard';
import { VisitorSessionFailureLimiter } from './visitor-session-failure-limiter';
import {
  VISITOR_SESSION_TTL_MS,
  VisitorSessionTokens,
} from './visitor-session-tokens';

/**
 * Socket namespace `/visitor`: handshake with the SAME verification of the
 * HTTP guard, one room per `hubId:visitorId`, delivery only to the owner,
 * connection limits and the cut on expiry / poster rotation.
 */
describe('VisitorGateway (/visitor)', () => {
  const ORG_A = '11111111-1111-4111-8111-111111111111';
  const ORG_B = '22222222-2222-4222-8222-222222222222';
  const HUB_A = `vk-${ORG_A}`;
  const HUB_B = `vk-${ORG_B}`;
  const TOKEN_A = 'AbCdEfGhIjKlMnOpQrStUv';
  const TOKEN_B = 'ZyXwVuTsRqPoNmLkJiHgFe';

  interface FakeSocket {
    id: string;
    handshake: {
      auth: Record<string, unknown>;
      address: string;
      headers: Record<string, string>;
    };
    data: Record<string, unknown>;
    disconnected: boolean;
    emit: jest.Mock;
    disconnect: jest.Mock;
  }

  let hubs: Record<string, Hub>;
  let findOne: jest.Mock;
  let tokens: VisitorSessionTokens;
  let cache: VirtualHubStateCache;
  let limiter: HubAuthFailureLimiter;
  let gateway: VisitorGateway;
  let middleware: (
    socket: VisitorSocket,
    next: (error?: Error) => void,
  ) => void;
  let socketSeq: number;

  function makeHub(hubId: string, organizationId: string, token: string): Hub {
    return {
      hubId,
      type: HubType.VIRTUAL_KIOSK,
      organizationId,
      active: true,
      publicAccessToken: token,
    } as Hub;
  }

  function issue(
    hubId = HUB_A,
    organizationId = ORG_A,
    accessToken = TOKEN_A,
    visitorId?: string,
    now?: number,
  ): { token: string; visitorId: string } {
    return tokens.issue({ hubId, organizationId, accessToken, visitorId }, now);
  }

  function makeSocket(
    auth: Record<string, unknown>,
    address = '203.0.113.20',
  ): FakeSocket {
    socketSeq += 1;
    const socket: FakeSocket = {
      id: `sock-${socketSeq}`,
      handshake: { auth, address, headers: {} },
      data: {},
      disconnected: false,
      emit: jest.fn(),
      disconnect: jest.fn(() => {
        socket.disconnected = true;
        // socket.io calls the gateway back on a server-side disconnect.
        gateway.handleDisconnect(socket as unknown as VisitorSocket);
      }),
    };
    return socket;
  }

  function authenticate(socket: FakeSocket): Promise<Error | undefined> {
    return new Promise((resolve) => {
      middleware(socket as unknown as VisitorSocket, (error) => resolve(error));
    });
  }

  /** Middleware (before CONNECT) + `handleConnection`, like socket.io. */
  async function connect(
    token: string,
    address?: string,
  ): Promise<{ socket: FakeSocket; error: Error | undefined }> {
    const socket = makeSocket({ visitorToken: token }, address);
    const error = await authenticate(socket);
    if (!error) {
      gateway.handleConnection(socket as unknown as VisitorSocket);
    }
    return { socket, error };
  }

  function target(
    visitorId: string,
    hubId = HUB_A,
    organizationId: string | null = ORG_A,
  ): VisitorEventTarget {
    return { kind: 'visitor', hubId, visitorId, organizationId };
  }

  const EVENT: LiveVoiceEvent = {
    type: 'awaiting_resident',
    sessionId: 'session-1',
    waiting: true,
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    socketSeq = 0;
    hubs = {
      [HUB_A]: makeHub(HUB_A, ORG_A, TOKEN_A),
      [HUB_B]: makeHub(HUB_B, ORG_B, TOKEN_B),
    };
    findOne = jest.fn(({ where }: { where: { hubId: string } }) =>
      Promise.resolve(hubs[where.hubId] ?? null),
    );
    tokens = new VisitorSessionTokens(
      new ConfigService({ BETTER_AUTH_SECRET: 'x'.repeat(48) }),
    );
    cache = new VirtualHubStateCache();
    limiter = new HubAuthFailureLimiter();
    const guard = new VisitorSessionGuard(
      { findOne } as unknown as Repository<Hub>,
      tokens,
      cache,
      new Reflector(),
      new VisitorSessionFailureLimiter(),
    );
    gateway = new VisitorGateway(guard, limiter);
    gateway.afterInit({
      use: (fn: typeof middleware) => {
        middleware = fn;
      },
    } as unknown as VisitorNamespace);
  });

  afterEach(() => {
    gateway.onModuleDestroy();
    limiter.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('handshake (misma verificación que el guard HTTP)', () => {
    it('token válido -> conecta y queda registrado', async () => {
      const { socket, error } = await connect(issue().token);

      expect(error).toBeUndefined();
      expect(socket.disconnected).toBe(false);
      expect(gateway.connectionCount).toBe(1);
      expect(socket.data.visitor).toEqual(
        expect.objectContaining({ hubId: HUB_A, organizationId: ORG_A }),
      );
    });

    it.each([
      ['sin auth', {}],
      ['visitorToken vacío', { visitorToken: '' }],
      ['visitorToken que no es string', { visitorToken: 123 }],
      ['token basura', { visitorToken: 'basura' }],
      [
        'credencial de hub en vez de sesión de visitante',
        { hubId: 'kiosk-1', hubSecret: 'secreto' },
      ],
    ])('%s -> unauthorized genérico, sin registrar', async (_label, auth) => {
      const socket = makeSocket(auth);

      const error = await authenticate(socket);

      expect(error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
      expect(gateway.connectionCount).toBe(0);
      expect(socket.data.visitor).toBeUndefined();
    });

    it('firma de otra clave -> unauthorized', async () => {
      const foreign = new VisitorSessionTokens(
        new ConfigService({ BETTER_AUTH_SECRET: 'y'.repeat(48) }),
      );
      const { token } = foreign.issue({
        hubId: HUB_A,
        organizationId: ORG_A,
        accessToken: TOKEN_A,
      });

      const { error } = await connect(token);

      expect(error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
    });

    it('token vencido -> unauthorized', async () => {
      const issuedAt = Date.now() - VISITOR_SESSION_TTL_MS - 5_000;
      const { token } = issue(HUB_A, ORG_A, TOKEN_A, undefined, issuedAt);

      const { error } = await connect(token);

      expect(error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
      expect(gateway.connectionCount).toBe(0);
    });

    it('afiche rotado (la huella ya no coincide) -> unauthorized', async () => {
      const { token } = issue();
      hubs[HUB_A] = makeHub(HUB_A, ORG_A, 'OtroTokenDeAcceso00000');
      cache.invalidate(HUB_A);

      const { error } = await connect(token);

      expect(error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
    });

    it('acceso deshabilitado -> unauthorized', async () => {
      const { token } = issue();
      hubs[HUB_A] = { ...hubs[HUB_A], active: false };

      const { error } = await connect(token);

      expect(error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
    });

    it('el hub dejó de ser un kiosco virtual -> unauthorized', async () => {
      const { token } = issue();
      hubs[HUB_A] = { ...hubs[HUB_A], type: HubType.WEB_KIOSK };

      const { error } = await connect(token);

      expect(error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
    });

    it('el token nunca se escribe en los logs', async () => {
      const { token } = issue();
      hubs[HUB_A] = { ...hubs[HUB_A], active: false };
      const warn = jest.spyOn(Logger.prototype, 'warn');

      await connect(token);
      await connect('basura');

      expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
    });

    it('revocado mientras se verificaba el handshake -> no se acepta', async () => {
      const { token } = issue();
      let release: (hub: Hub) => void = () => undefined;
      findOne.mockImplementationOnce(
        () =>
          new Promise<Hub>((resolve) => {
            release = resolve;
          }),
      );
      const socket = makeSocket({ visitorToken: token });
      const pending = authenticate(socket);

      gateway.revokeHub(HUB_A, 'rotate');
      release(hubs[HUB_A]);

      expect((await pending)?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
      expect(gateway.connectionCount).toBe(0);
    });

    it('revocado entre el middleware y el registro -> se desconecta', async () => {
      const socket = makeSocket({ visitorToken: issue().token });
      expect(await authenticate(socket)).toBeUndefined();

      gateway.revokeHub(HUB_A, 'disable');
      gateway.handleConnection(socket as unknown as VisitorSocket);

      expect(socket.disconnected).toBe(true);
      expect(gateway.connectionCount).toBe(0);
    });

    it('un socket sin identidad en handleConnection se desconecta', () => {
      const socket = makeSocket({});

      gateway.handleConnection(socket as unknown as VisitorSocket);

      expect(socket.disconnected).toBe(true);
    });
  });

  describe('límites de conexión', () => {
    it(`por IP: la conexión ${VISITOR_SOCKET_MAX_PER_IP + 1} de una misma IP se rechaza; otra IP entra`, async () => {
      for (let i = 0; i < VISITOR_SOCKET_MAX_PER_IP; i++) {
        expect((await connect(issue().token, '198.51.100.7')).error).toBe(
          undefined,
        );
      }

      const blocked = await connect(issue().token, '198.51.100.7');
      const other = await connect(issue().token, '198.51.100.8');

      expect(blocked.error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
      expect(other.error).toBeUndefined();
      expect(gateway.connectionCount).toBe(VISITOR_SOCKET_MAX_PER_IP + 1);
    });

    it('por IP: al desconectarse uno, vuelve a haber lugar', async () => {
      const sockets: FakeSocket[] = [];
      for (let i = 0; i < VISITOR_SOCKET_MAX_PER_IP; i++) {
        sockets.push((await connect(issue().token, '198.51.100.7')).socket);
      }
      gateway.handleDisconnect(sockets[0] as unknown as VisitorSocket);

      expect(
        (await connect(issue().token, '198.51.100.7')).error,
      ).toBeUndefined();
    });

    it(`por condominio: la conexión ${VISITOR_SOCKET_MAX_PER_HUB + 1} se rechaza y NO afecta a otro condominio`, async () => {
      for (let i = 0; i < VISITOR_SOCKET_MAX_PER_HUB; i++) {
        const { error } = await connect(issue().token, `10.0.${i}.1`);
        expect(error).toBeUndefined();
      }

      const blocked = await connect(issue().token, '10.1.0.1');
      const otherCondo = await connect(
        issue(HUB_B, ORG_B, TOKEN_B).token,
        '10.1.0.2',
      );

      expect(blocked.error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
      expect(otherCondo.error).toBeUndefined();
    });

    it(`por sesión de visitante: con más de ${VISITOR_SOCKET_MAX_PER_VISITOR} sockets se desconecta el más antiguo`, async () => {
      const session = issue();
      const sockets: FakeSocket[] = [];
      for (let i = 0; i <= VISITOR_SOCKET_MAX_PER_VISITOR; i++) {
        sockets.push((await connect(session.token, `10.2.0.${i}`)).socket);
      }

      expect(sockets[0].disconnected).toBe(true);
      expect(sockets[VISITOR_SOCKET_MAX_PER_VISITOR].disconnected).toBe(false);
      expect(gateway.connectionCount).toBe(VISITOR_SOCKET_MAX_PER_VISITOR);
    });

    it(`handshakes rechazados: tras ${VISITOR_SOCKET_MAX_FAILURES_PER_IP} de una IP, se bloquea sin verificar (ni un token válido entra)`, async () => {
      for (let i = 0; i < VISITOR_SOCKET_MAX_FAILURES_PER_IP; i++) {
        await connect('basura', '192.0.2.9');
      }
      findOne.mockClear();

      const blocked = await connect(issue().token, '192.0.2.9');
      const otherIp = await connect(issue().token, '192.0.2.10');

      expect(blocked.error?.message).toBe(VISITOR_WS_UNAUTHORIZED_ERROR);
      expect(otherIp.error).toBeUndefined();
    });

    it('las cuentas vuelven a cero cuando todos se desconectan (sin fuga)', async () => {
      const sockets: FakeSocket[] = [];
      for (let i = 0; i < 5; i++) {
        sockets.push((await connect(issue().token, `10.3.0.${i}`)).socket);
      }
      for (const socket of sockets) {
        gateway.handleDisconnect(socket as unknown as VisitorSocket);
        // A second disconnect of the same socket must not go negative.
        gateway.handleDisconnect(socket as unknown as VisitorSocket);
      }

      expect(gateway.connectionCount).toBe(0);
      for (let i = 0; i < VISITOR_SOCKET_MAX_PER_HUB; i++) {
        expect(
          (await connect(issue().token, `10.4.${i}.1`)).error,
        ).toBeUndefined();
      }
    });
  });

  describe('entrega solo al dueño de la sesión', () => {
    it('concierge:voice_event llega al celular dueño y a nadie más', async () => {
      const owner = issue();
      const neighbour = issue();
      const otherCondo = issue(HUB_B, ORG_B, TOKEN_B);
      const ownerSocket = (await connect(owner.token, '10.5.0.1')).socket;
      const neighbourSocket = (await connect(neighbour.token, '10.5.0.2'))
        .socket;
      const otherSocket = (await connect(otherCondo.token, '10.5.0.3')).socket;

      const delivered = gateway.sendVoiceEvent(target(owner.visitorId), EVENT);

      expect(delivered).toBe(true);
      expect(ownerSocket.emit).toHaveBeenCalledWith(LIVE_VOICE_EVENT, EVENT);
      expect(neighbourSocket.emit).not.toHaveBeenCalled();
      expect(otherSocket.emit).not.toHaveBeenCalled();
    });

    it('visitor:response:<sessionId> llega solo al dueño, con el sessionId en el payload', async () => {
      const owner = issue();
      const neighbour = issue();
      const ownerSocket = (await connect(owner.token, '10.5.0.1')).socket;
      const neighbourSocket = (await connect(neighbour.token, '10.5.0.2'))
        .socket;
      const timestamp = new Date();

      const delivered = gateway.sendVisitorResponse(
        target(owner.visitorId),
        'session-9',
        { approved: true, entryRegistered: true, timestamp },
      );

      expect(delivered).toBe(true);
      expect(ownerSocket.emit).toHaveBeenCalledWith(
        'visitor:response:session-9',
        {
          approved: true,
          entryRegistered: true,
          timestamp,
          sessionId: 'session-9',
        },
      );
      expect(neighbourSocket.emit).not.toHaveBeenCalled();
    });

    it('todos los sockets de la MISMA sesión de visitante lo reciben (recarga de la pestaña)', async () => {
      const owner = issue();
      const first = (await connect(owner.token, '10.5.0.1')).socket;
      const second = (await connect(owner.token, '10.5.0.2')).socket;

      gateway.sendVoiceEvent(target(owner.visitorId), EVENT);

      expect(first.emit).toHaveBeenCalledTimes(1);
      expect(second.emit).toHaveBeenCalledTimes(1);
    });

    it('la sesión renovada (mismo visitorId, token nuevo) sigue recibiendo los eventos', async () => {
      const owner = issue();
      const renewed = issue(HUB_A, ORG_A, TOKEN_A, owner.visitorId);
      const socket = (await connect(renewed.token)).socket;

      expect(gateway.sendVoiceEvent(target(owner.visitorId), EVENT)).toBe(true);
      expect(socket.emit).toHaveBeenCalledTimes(1);
    });

    it('el mismo visitorId en OTRO hub no recibe nada (la sala es hubId:visitorId)', async () => {
      const owner = issue();
      const sameIdElsewhere = issue(HUB_B, ORG_B, TOKEN_B, owner.visitorId);
      const elsewhere = (await connect(sameIdElsewhere.token)).socket;

      const delivered = gateway.sendVoiceEvent(target(owner.visitorId), EVENT);

      expect(delivered).toBe(false);
      expect(elsewhere.emit).not.toHaveBeenCalled();
    });

    it('condominio distinto al de la sesión -> no se entrega', async () => {
      const owner = issue();
      const socket = (await connect(owner.token)).socket;

      const delivered = gateway.sendVoiceEvent(
        target(owner.visitorId, HUB_A, ORG_B),
        EVENT,
      );

      expect(delivered).toBe(false);
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('dueño desconectado -> false (el celular se respalda con /status)', async () => {
      const owner = issue();
      const socket = (await connect(owner.token)).socket;
      gateway.handleDisconnect(socket as unknown as VisitorSocket);

      expect(gateway.sendVoiceEvent(target(owner.visitorId), EVENT)).toBe(
        false,
      );
      expect(socket.emit).not.toHaveBeenCalled();
    });
  });

  describe('corte', () => {
    it('rotar o deshabilitar el afiche corta TODOS los sockets de ese hub y solo de ese hub', async () => {
      const a1 = (await connect(issue().token, '10.6.0.1')).socket;
      const a2 = (await connect(issue().token, '10.6.0.2')).socket;
      const b1 = (await connect(issue(HUB_B, ORG_B, TOKEN_B).token, '10.6.0.3'))
        .socket;
      const revoked = jest.fn();
      gateway.onHubRevoked(revoked);

      const disconnected = gateway.revokeHub(HUB_A, 'rotate');

      expect(disconnected).toBe(2);
      expect(a1.disconnected).toBe(true);
      expect(a2.disconnected).toBe(true);
      expect(b1.disconnected).toBe(false);
      expect(revoked).toHaveBeenCalledWith(HUB_A);
      expect(gateway.connectionCount).toBe(1);
    });

    it('tras el corte no se entrega nada a los sockets del afiche anterior', async () => {
      const owner = issue();
      const socket = (await connect(owner.token)).socket;
      gateway.revokeHub(HUB_A, 'rotate');

      expect(gateway.sendVoiceEvent(target(owner.visitorId), EVENT)).toBe(
        false,
      );
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('un hub cuyo id es prefijo de otro no arrastra a los sockets del otro', async () => {
      const longer = `${HUB_A}-2`;
      hubs[longer] = makeHub(longer, ORG_B, TOKEN_B);
      const socket = (await connect(issue(longer, ORG_B, TOKEN_B).token))
        .socket;

      expect(gateway.revokeHub(HUB_A, 'rotate')).toBe(0);
      expect(socket.disconnected).toBe(false);
    });

    it('cancelar la suscripción deja de avisar; un listener que falla no impide el corte', async () => {
      const socket = (await connect(issue().token)).socket;
      const quiet = jest.fn();
      const unsubscribe = gateway.onHubRevoked(quiet);
      unsubscribe();
      gateway.onHubRevoked(() => {
        throw new Error('listener roto');
      });

      expect(() => gateway.revokeHub(HUB_A, 'rotate')).not.toThrow();
      expect(quiet).not.toHaveBeenCalled();
      expect(socket.disconnected).toBe(true);
    });

    it('el socket se corta cuando vence su token', async () => {
      jest.useFakeTimers();
      const { socket } = await connect(issue().token);
      expect(socket.disconnected).toBe(false);

      jest.advanceTimersByTime(VISITOR_SESSION_TTL_MS + 2_000);

      expect(socket.disconnected).toBe(true);
      expect(gateway.connectionCount).toBe(0);
    });

    it('un evento no se entrega a un socket cuyo token ya venció', async () => {
      const owner = issue();
      const { socket } = await connect(owner.token);
      const realNow = Date.now();
      jest
        .spyOn(Date, 'now')
        .mockReturnValue(realNow + VISITOR_SESSION_TTL_MS + 5_000);

      expect(gateway.sendVoiceEvent(target(owner.visitorId), EVENT)).toBe(
        false,
      );
      expect(socket.emit).not.toHaveBeenCalled();
    });
  });
});
