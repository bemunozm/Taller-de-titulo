import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DOOR_OPEN_EVENT,
  HUB_DISPLACEMENT_WARN_THRESHOLD,
  HUB_EVENT_RATE_LIMIT,
  HUB_WS_UNAUTHORIZED_ERROR,
  HubGateway,
  type HubNamespace,
  type HubSocket,
} from './hub.gateway';
import { Hub, HubType } from './entities/hub.entity';
import { hashPassword } from '../auth/utils/auth.util';
import {
  HUB_AUTH_MAX_FAILURES,
  HUB_AUTH_MAX_IN_FLIGHT_GLOBAL,
  HUB_AUTH_MAX_IN_FLIGHT_PER_IP,
  HubAuthFailureLimiter,
} from './hub-auth-failure-limiter';
import { HubCredentialCache } from './hub-credential-cache';
import { HubEventAuditor } from './hub-event-auditor';
import { anyNumber, anyString } from '../test-utils/matchers';

/**
 * Fase 1, Bloque A1.1 (H1/H2) y Fase 4 · P4 (D6/D7).
 *
 * Cubre:
 *  - H1: el middleware del namespace valida el `hubSecret` contra el
 *    `secretHash` PROPIO del hub ANTES del CONNECT (rechazo con un error
 *    genérico) y deja la identidad (`hubId`, `type`, `organizationId`) en
 *    `socket.data.hub`; `handleConnection` solo registra.
 *  - D7: `sendDoorOpen` solo llega a hubs `physical-hub` (nunca a un
 *    `web-kiosk`, ni por sesión ni por condominio); `sendVisitorResponse` solo
 *    al socket dueño de la sesión, sin caer al condominio.
 *  - Handlers `hub:*` con la identidad del handshake (nunca el `hubId` del
 *    body); reconexión last-wins; desconexión al rotar o desactivar.
 */
describe('HubGateway', () => {
  let gateway: HubGateway;
  let hubRepository: jest.Mocked<Repository<Hub>>;
  let limiter: HubAuthFailureLimiter;
  let cache: HubCredentialCache;
  let eventAuditor: {
    recordDisplacement: jest.Mock;
    recordLinkRecovered: jest.Mock;
    recordDoorOpenRejected: jest.Mock;
  };
  let middleware: (socket: HubSocket, next: (error?: Error) => void) => void;

  const ORG_A = '11111111-1111-4111-8111-111111111111';
  const ORG_B = '22222222-2222-4222-8222-222222222222';
  const SECRET = 'secret-del-hub';

  let secretHash: string;

  /** Socket de prueba: el MISMO objeto pasa por el middleware y los handlers. */
  interface FakeSocket {
    id: string;
    handshake: {
      auth: Record<string, unknown>;
      address: string;
      headers: Record<string, string>;
    };
    data: { hub?: unknown; authRevocation?: number };
    disconnected: boolean;
    emit: jest.Mock;
    disconnect: jest.Mock;
  }

  function makeSocket(
    id: string,
    auth: Record<string, unknown> = {},
    address = '203.0.113.20',
  ): FakeSocket {
    const socket: FakeSocket = {
      id,
      handshake: { auth, address, headers: {} },
      data: {},
      disconnected: false,
      emit: jest.fn(),
      disconnect: jest.fn(() => {
        socket.disconnected = true;
      }),
    };
    return socket;
  }

  function asHubSocket(socket: FakeSocket): HubSocket {
    return socket as unknown as HubSocket;
  }

  function mockHub(
    hubId: string,
    organizationId: string | null,
    type: HubType = HubType.PHYSICAL_HUB,
    hash: string | null = secretHash,
    config: unknown = null,
  ): Hub {
    return {
      id: `uuid-${hubId}`,
      hubId,
      organizationId,
      type,
      secretHash: hash,
      active: true,
      config,
    } as Hub;
  }

  /** `mockHub` diferido: las tablas de `it.each` se arman antes del `beforeAll`. */
  function mockHubLater(hubId: string, hash?: string | null): () => Hub {
    return () => mockHub(hubId, ORG_A, HubType.PHYSICAL_HUB, hash);
  }

  /** Corre el middleware de `/hub`: `undefined` si acepta, el error si rechaza. */
  function authenticate(socket: FakeSocket): Promise<Error | undefined> {
    return new Promise((resolve) => {
      middleware(asHubSocket(socket), (error) => resolve(error));
    });
  }

  /** Middleware (antes del CONNECT) + `handleConnection`, como socket.io. */
  async function connectHub(
    hubId: string,
    organizationId: string | null,
    type: HubType = HubType.PHYSICAL_HUB,
    socketId = `sock-${hubId}`,
    accessType?: 'vehicular' | 'pedestrian' | 'all',
  ): Promise<FakeSocket> {
    hubRepository.findOne.mockResolvedValueOnce(
      mockHub(
        hubId,
        organizationId,
        type,
        secretHash,
        accessType ? { accessType } : null,
      ),
    );
    const socket = makeSocket(socketId, { hubId, hubSecret: SECRET });
    const error = await authenticate(socket);
    if (error) {
      throw error;
    }
    gateway.handleConnection(asHubSocket(socket));
    return socket;
  }

  function emittedEvents(socket: FakeSocket): string[] {
    return (socket.emit.mock.calls as unknown[][]).map(
      (call) => call[0] as string,
    );
  }

  beforeAll(async () => {
    secretHash = await hashPassword(SECRET);
  });

  beforeEach(async () => {
    eventAuditor = {
      recordDisplacement: jest.fn(),
      recordLinkRecovered: jest.fn(),
      recordDoorOpenRejected: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HubGateway,
        HubAuthFailureLimiter,
        HubCredentialCache,
        {
          provide: HubEventAuditor,
          useValue: eventAuditor,
        },
        {
          provide: getRepositoryToken(Hub),
          useValue: { findOne: jest.fn() },
        },
      ],
    }).compile();

    gateway = module.get(HubGateway);
    hubRepository = module.get(getRepositoryToken(Hub));
    limiter = module.get(HubAuthFailureLimiter);
    cache = module.get(HubCredentialCache);
    const namespace = {
      use: (fn: typeof middleware) => {
        middleware = fn;
      },
    };
    gateway.afterInit(namespace as unknown as HubNamespace);
  });

  describe('middleware de /hub (H1 — autenticación ANTES del CONNECT)', () => {
    it('acepta un hub con SU propio secret, deja su identidad en socket.data.hub y handleConnection lo registra', async () => {
      hubRepository.findOne.mockResolvedValueOnce(mockHub('hub-A', ORG_A));
      const socket = makeSocket('sock-1', {
        hubId: 'hub-A',
        hubSecret: SECRET,
      });

      await expect(authenticate(socket)).resolves.toBeUndefined();
      expect(socket.data.hub).toEqual({
        hubId: 'hub-A',
        type: HubType.PHYSICAL_HUB,
        organizationId: ORG_A,
      });

      gateway.handleConnection(asHubSocket(socket));

      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(socket.emit).toHaveBeenCalledWith(
        'hub:connected',
        expect.objectContaining({ hubId: 'hub-A' }),
      );
      expect(gateway.isHubConnected('hub-A')).toBe(true);
    });

    it('un kiosko web también se registra, con type web-kiosk', async () => {
      const socket = await connectHub('kiosk-A', ORG_A, HubType.WEB_KIOSK);

      expect(socket.data.hub).toEqual(
        expect.objectContaining({ type: HubType.WEB_KIOSK }),
      );
      expect(gateway.getConnectedHubs()).toEqual([
        expect.objectContaining({ hubId: 'kiosk-A', type: HubType.WEB_KIOSK }),
      ]);
    });

    it.each([
      [
        'secret de otro hub (impersonación)',
        { hubId: 'hub-A', hubSecret: 'secret-de-otro-hub' },
        mockHubLater('hub-A'),
      ],
      [
        'hubId desconocido o inactivo',
        { hubId: 'hub-fantasma', hubSecret: 'lo-que-sea' },
        null,
      ],
      [
        'hub sin secretHash provisionado',
        { hubId: 'hub-legacy', hubSecret: 'cualquier-cosa' },
        mockHubLater('hub-legacy', null),
      ],
    ])(
      'RECHAZA %s antes del CONNECT con el mismo error genérico',
      async (_case, auth, storedHub) => {
        hubRepository.findOne.mockResolvedValueOnce(
          storedHub === null ? null : storedHub(),
        );
        const socket = makeSocket('sock-x', auth);

        const error = await authenticate(socket);

        expect(error).toBeInstanceOf(Error);
        expect(error?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
        expect(socket.data.hub).toBeUndefined();
        expect(socket.emit).not.toHaveBeenCalled();
        expect(gateway.isHubConnected(String(auth.hubId))).toBe(false);
      },
    );

    it('RECHAZA un handshake sin credenciales (o con tipos inesperados) sin consultar la BD', async () => {
      const socket = makeSocket('sock-5', { hubId: 123, hubSecret: ['x'] });

      const error = await authenticate(socket);

      expect(error?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
      expect(hubRepository.findOne.mock.calls).toHaveLength(0);
    });

    it('si la BD falla, rechaza con el error genérico (sin propagar el detalle)', async () => {
      hubRepository.findOne.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const socket = makeSocket('sock-6', {
        hubId: 'hub-A',
        hubSecret: SECRET,
      });

      const error = await authenticate(socket);

      expect(error?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
    });

    it('respeta las revocaciones: un hub revocado mientras se verificaba su secret se rechaza', async () => {
      let resolveLookup: (hub: Hub) => void = () => undefined;
      hubRepository.findOne.mockImplementationOnce(
        () =>
          new Promise<Hub>((resolve) => {
            resolveLookup = resolve;
          }),
      );
      const socket = makeSocket('sock-carrera', {
        hubId: 'hub-A',
        hubSecret: SECRET,
      });

      const authenticating = authenticate(socket);
      gateway.disconnectHub('hub-A', 'secret rotado');
      resolveLookup(mockHub('hub-A', ORG_A));

      await expect(authenticating).resolves.toEqual(
        new Error(HUB_WS_UNAUTHORIZED_ERROR),
      );
      expect(socket.data.hub).toBeUndefined();
    });

    it('respeta las revocaciones: un hub revocado entre el middleware y el registro no se registra', async () => {
      hubRepository.findOne.mockResolvedValueOnce(mockHub('hub-A', ORG_A));
      const socket = makeSocket('sock-1', {
        hubId: 'hub-A',
        hubSecret: SECRET,
      });
      await expect(authenticate(socket)).resolves.toBeUndefined();

      gateway.disconnectHub('hub-A', 'hub desactivado');
      gateway.handleConnection(asHubSocket(socket));

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(gateway.isHubConnected('hub-A')).toBe(false);
      expect(emittedEvents(socket)).not.toContain('hub:connected');
    });

    it('handleConnection sin identidad del middleware (no debería pasar): desconecta', () => {
      const socket = makeSocket('sock-sin-identidad');

      gateway.handleConnection(asHubSocket(socket));

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(gateway.getConnectedHubs()).toEqual([]);
    });
  });

  /**
   * Fase 4 · P4.B (D9, cyber M1/M2/N1/B7): caché de credenciales verificadas
   * antes del limitador (el mismo que `HubAuthGuard`); el intento con bcrypt
   * se reserva antes de verificarse. Respuesta genérica.
   */
  describe('middleware de /hub: caché de credenciales y límite de intentos', () => {
    const IP = '203.0.113.20';
    const BAD_AUTH = { hubId: 'hub-A', hubSecret: 'secret-incorrecto' };
    const GOOD_AUTH = { hubId: 'hub-A', hubSecret: SECRET };

    function exhaustIp(ip: string = IP, hubId: string = 'hub-A'): void {
      for (let i = 0; i < HUB_AUTH_MAX_FAILURES; i++) {
        const reservation = limiter.tryBegin(ip, hubId);
        if (reservation.ok) {
          reservation.attempt.fail();
        }
      }
    }

    afterEach(() => {
      limiter.onModuleDestroy();
      cache.onModuleDestroy();
    });

    it('IP bloqueada y hub sin credencial cacheada: error genérico SIN consultar la BD (sin bcrypt)', async () => {
      exhaustIp();
      hubRepository.findOne.mockResolvedValue(mockHub('hub-A', ORG_A));
      const socket = makeSocket('good-1', GOOD_AUTH);

      const error = await authenticate(socket);

      expect(error?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
      expect(hubRepository.findOne.mock.calls).toHaveLength(0);
      expect(socket.data.hub).toBeUndefined();
    });

    it('el hub legítimo (cacheado) reconecta con su IP bloqueada y bajo una ráfaga global, sin BD', async () => {
      hubRepository.findOne.mockResolvedValue(mockHub('hub-A', ORG_A));
      await expect(
        authenticate(makeSocket('primera', GOOD_AUTH)),
      ).resolves.toBeUndefined();
      exhaustIp();
      for (let i = 0; i < HUB_AUTH_MAX_IN_FLIGHT_GLOBAL; i++) {
        limiter.tryBegin(`198.51.100.${i + 1}`, 'hub-A');
      }
      hubRepository.findOne.mockClear();

      const socket = makeSocket('reconexion', GOOD_AUTH);
      await expect(authenticate(socket)).resolves.toBeUndefined();

      expect(hubRepository.findOne.mock.calls).toHaveLength(0);
      expect(socket.data.hub).toEqual({
        hubId: 'hub-A',
        type: HubType.PHYSICAL_HUB,
        organizationId: ORG_A,
      });
    });

    it('un secret incorrecto para un hubId cacheado no autentica y cuenta como fallo', async () => {
      hubRepository.findOne.mockResolvedValue(mockHub('hub-A', ORG_A));
      await authenticate(makeSocket('primera', GOOD_AUTH));

      const error = await authenticate(makeSocket('mala', BAD_AUTH));

      expect(error?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
      expect(limiter.stats().trackedIps).toBe(1);
    });

    it.each([
      ['secret rotado', 'secret rotado'],
      ['hub desactivado', 'hub desactivado'],
      ['tipo cambiado', 'tipo cambiado (physical-hub -> web-kiosk)'],
      ['condominio cambiado', 'condominio cambiado'],
    ])(
      'disconnectHub (%s) invalida la credencial cacheada',
      async (_case, reason) => {
        hubRepository.findOne.mockResolvedValue(mockHub('hub-A', ORG_A));
        await authenticate(makeSocket('primera', GOOD_AUTH));
        expect(cache.size()).toBe(1);

        gateway.disconnectHub('hub-A', reason);

        expect(cache.size()).toBe(0);
        hubRepository.findOne.mockClear();
        await authenticate(makeSocket('reconexion', GOOD_AUTH));
        expect(hubRepository.findOne.mock.calls).toHaveLength(1);
      },
    );

    it('sin oráculo de hubId: bajo bloqueo, un hubId existente sin caché y uno inexistente reciben el mismo error', async () => {
      exhaustIp();
      exhaustIp(IP, 'hub-fantasma');
      hubRepository.findOne.mockResolvedValue(mockHub('hub-A', ORG_A));

      const existing = await authenticate(makeSocket('a', GOOD_AUTH));
      const unknown = await authenticate(
        makeSocket('b', { hubId: 'hub-fantasma', hubSecret: 'x' }),
      );

      expect(existing?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
      expect(unknown?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
      expect(hubRepository.findOne.mock.calls).toHaveLength(0);
    });

    it('ráfaga concurrente de 100 handshakes desde una IP: como mucho 3 bcrypt', async () => {
      hubRepository.findOne.mockImplementation(
        () =>
          new Promise<Hub>((resolve) => {
            setTimeout(() => resolve(mockHub('hub-A', ORG_A)), 20);
          }),
      );

      const errors = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          authenticate(makeSocket(`rafaga-${i}`, BAD_AUTH)),
        ),
      );

      expect(
        errors.every((e) => e?.message === HUB_WS_UNAUTHORIZED_ERROR),
      ).toBe(true);
      expect(hubRepository.findOne.mock.calls.length).toBeLessThanOrEqual(
        HUB_AUTH_MAX_IN_FLIGHT_PER_IP,
      );
    });

    it('el bloqueo es por IP: un handshake desde otra IP sigue autenticando', async () => {
      exhaustIp();
      hubRepository.findOne.mockResolvedValue(mockHub('hub-A', ORG_A));

      await expect(
        authenticate(makeSocket('otra-ip', GOOD_AUTH, '198.51.100.9')),
      ).resolves.toBeUndefined();
    });

    it('un handshake sin credenciales no reserva intento (no hubo bcrypt)', async () => {
      const tryBegin = jest.spyOn(limiter, 'tryBegin');

      await authenticate(makeSocket('sin-credenciales', {}));

      expect(tryBegin).not.toHaveBeenCalled();
    });

    it.each([
      ['demasiado largo', 'h'.repeat(65)],
      ['con caracteres fuera del patrón', 'hub A/../x'],
    ])(
      'hubId %s: unauthorized genérico sin consultar la BD',
      async (_case, hubId) => {
        const error = await authenticate(
          makeSocket('hubid-invalido', { hubId, hubSecret: SECRET }),
        );

        expect(error?.message).toBe(HUB_WS_UNAUTHORIZED_ERROR);
        expect(hubRepository.findOne.mock.calls).toHaveLength(0);
      },
    );

    it('una revocación durante el handshake no cuenta como fallo ni deja la credencial en caché', async () => {
      let resolveLookup: (hub: Hub) => void = () => undefined;
      hubRepository.findOne.mockImplementationOnce(
        () =>
          new Promise<Hub>((resolve) => {
            resolveLookup = resolve;
          }),
      );

      const authenticating = authenticate(makeSocket('carrera', GOOD_AUTH));
      gateway.disconnectHub('hub-A', 'secret rotado');
      resolveLookup(mockHub('hub-A', ORG_A));
      await authenticating;

      expect(limiter.stats()).toEqual({
        inFlight: 0,
        trackedIps: 0,
        trackedHubPairs: 0,
      });
      expect(cache.size()).toBe(0);
    });
  });

  describe('reconexión con el mismo hubId (last-wins)', () => {
    it('desconecta el socket anterior y deja registrado el nuevo', async () => {
      const oldSocket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-old',
        'all',
      );
      const newSocket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-new',
        'all',
      );

      expect(oldSocket.disconnect).toHaveBeenCalled();
      expect(newSocket.disconnect).not.toHaveBeenCalled();

      gateway.sendDoorOpen(
        { hubId: 'hub-A', organizationId: ORG_A },
        { type: 'pedestrian' },
      );
      expect(emittedEvents(newSocket)).toContain(DOOR_OPEN_EVENT);
      expect(emittedEvents(oldSocket)).not.toContain(DOOR_OPEN_EVENT);
    });

    it('la desconexión del socket anterior NO borra la entrada del socket nuevo', async () => {
      const oldSocket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-old',
      );
      await connectHub('hub-A', ORG_A, HubType.PHYSICAL_HUB, 'sock-new');

      gateway.handleDisconnect(asHubSocket(oldSocket));

      expect(gateway.isHubConnected('hub-A')).toBe(true);
    });

    it('la desconexión del socket vigente sí borra la entrada', async () => {
      const socket = await connectHub('hub-A', ORG_A);

      gateway.handleDisconnect(asHubSocket(socket));

      expect(gateway.isHubConnected('hub-A')).toBe(false);
    });

    it('un socket que se desconectó entre el middleware y el registro no se registra', async () => {
      hubRepository.findOne.mockResolvedValueOnce(mockHub('hub-A', ORG_A));
      const socket = makeSocket('sock-ido', {
        hubId: 'hub-A',
        hubSecret: SECRET,
      });
      await authenticate(socket);
      socket.disconnected = true;

      gateway.handleConnection(asHubSocket(socket));

      expect(gateway.isHubConnected('hub-A')).toBe(false);
    });
  });

  describe('sendDoorOpen (D7 — solo hubs físicos)', () => {
    /** Hub físico con `accessType: all` (modo legacy explícito): recibe ambos accesos. */
    const connectAll = (
      hubId: string,
      organizationId: string | null,
    ): Promise<FakeSocket> =>
      connectHub(
        hubId,
        organizationId,
        HubType.PHYSICAL_HUB,
        `sock-${hubId}`,
        'all',
      );

    it('va al hub FÍSICO de la sesión cuando está conectado (y a ningún otro)', async () => {
      const own = await connectAll('hub-A1', ORG_A);
      const other = await connectAll('hub-A2', ORG_A);

      const delivered = gateway.sendDoorOpen(
        { hubId: 'hub-A1', organizationId: ORG_A },
        { type: 'vehicular', visitId: 'visit-1' },
      );

      expect(delivered).toBe(1);
      expect(own.emit).toHaveBeenCalledWith(DOOR_OPEN_EVENT, {
        type: 'vehicular',
        visitId: 'visit-1',
        commandId: anyString(),
        issuedAt: anyNumber(),
      });
      expect(emittedEvents(other)).not.toContain(DOOR_OPEN_EVENT);
    });

    it('sesión de un KIOSKO: nunca al kiosko; va a los hubs físicos del condominio', async () => {
      const kiosk = await connectHub('kiosk-A', ORG_A, HubType.WEB_KIOSK);
      const physical1 = await connectAll('hub-A1', ORG_A);
      const physical2 = await connectAll('hub-A2', ORG_A);
      const otherOrg = await connectAll('hub-B', ORG_B);

      const delivered = gateway.sendDoorOpen(
        { hubId: 'kiosk-A', organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      expect(delivered).toBe(2);
      expect(emittedEvents(kiosk)).not.toContain(DOOR_OPEN_EVENT);
      expect(emittedEvents(physical1)).toContain(DOOR_OPEN_EVENT);
      expect(emittedEvents(physical2)).toContain(DOOR_OPEN_EVENT);
      expect(emittedEvents(otherOrg)).not.toContain(DOOR_OPEN_EVENT);
    });

    it('por condominio (sin hub de sesión, p. ej. LPR): solo a los físicos, nunca a un kiosko', async () => {
      const kiosk = await connectHub('kiosk-A', ORG_A, HubType.WEB_KIOSK);
      const physical = await connectAll('hub-A', ORG_A);

      const delivered = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular', plate: 'BBCD12' },
      );

      expect(delivered).toBe(1);
      expect(physical.emit).toHaveBeenCalledWith(DOOR_OPEN_EVENT, {
        // Minimización: la patente NO sale al dispositivo.
        type: 'vehicular',
        commandId: anyString(),
        issuedAt: anyNumber(),
      });
      expect(emittedEvents(kiosk)).not.toContain(DOOR_OPEN_EVENT);
    });

    it('hub de la sesión desconectado: cae a los físicos del condominio', async () => {
      const fallback = await connectAll('hub-A2', ORG_A);

      const delivered = gateway.sendDoorOpen(
        { hubId: 'hub-desconectado', organizationId: ORG_A },
        { type: 'vehicular' },
      );

      expect(delivered).toBe(1);
      expect(emittedEvents(fallback)).toContain(DOOR_OPEN_EVENT);
    });

    it('hub de la sesión de OTRO condominio: no lo usa (va a los físicos del condominio de la sesión)', async () => {
      const foreign = await connectAll('hub-B', ORG_B);
      const own = await connectAll('hub-A', ORG_A);

      gateway.sendDoorOpen(
        { hubId: 'hub-B', organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      expect(emittedEvents(foreign)).not.toContain(DOOR_OPEN_EVENT);
      expect(emittedEvents(own)).toContain(DOOR_OPEN_EVENT);
    });

    it('solo kioskos conectados en el condominio: no-op (0), no entrega a nadie', async () => {
      const kiosk = await connectHub('kiosk-A', ORG_A, HubType.WEB_KIOSK);

      const delivered = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      expect(delivered).toBe(0);
      expect(emittedEvents(kiosk)).not.toContain(DOOR_OPEN_EVENT);
    });

    it('condominio nulo: no-op (0), aunque haya hubs físicos sin condominio conectados', async () => {
      const orphan = await connectAll('hub-null', null);

      const delivered = gateway.sendDoorOpen(
        { hubId: 'hub-null', organizationId: null },
        { type: 'vehicular' },
      );

      expect(delivered).toBe(0);
      expect(emittedEvents(orphan)).not.toContain(DOOR_OPEN_EVENT);
    });
  });

  describe('sendDoorOpen con accessType (módulos ESP32 portón/puerta)', () => {
    const connectGate = (): Promise<FakeSocket> =>
      connectHub('gate-A', ORG_A, HubType.PHYSICAL_HUB, 's-gate', 'vehicular');
    const connectDoor = (): Promise<FakeSocket> =>
      connectHub('door-A', ORG_A, HubType.PHYSICAL_HUB, 's-door', 'pedestrian');
    const doorEvents = (socket: FakeSocket): number =>
      emittedEvents(socket).filter((event) => event === DOOR_OPEN_EVENT).length;

    it('vehicular -> solo el hub vehicular', async () => {
      const gate = await connectGate();
      const door = await connectDoor();

      const delivered = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular', plate: 'BBCD12' },
      );

      expect(delivered).toBe(1);
      expect(doorEvents(gate)).toBe(1);
      expect(doorEvents(door)).toBe(0);
    });

    it('pedestrian -> solo el hub peatonal', async () => {
      const gate = await connectGate();
      const door = await connectDoor();

      const delivered = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      expect(delivered).toBe(1);
      expect(doorEvents(door)).toBe(1);
      expect(doorEvents(gate)).toBe(0);
    });

    it('un hub con accessType "all" (modo legacy explícito) recibe ambos tipos', async () => {
      const legacy = await connectHub(
        'hub-pi',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-pi',
        'all',
      );
      const gate = await connectGate();

      const vehicular = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular' },
      );
      const pedestrian = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      expect(vehicular).toBe(2);
      expect(pedestrian).toBe(1);
      expect(doorEvents(legacy)).toBe(2);
      expect(doorEvents(gate)).toBe(1);
    });

    it('FAIL-CLOSED: un hub físico SIN accessType no recibe ninguna apertura', async () => {
      const legacy = await connectHub('hub-pi', ORG_A);
      const gate = await connectGate();

      const vehicular = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular' },
      );
      const pedestrian = gateway.sendDoorOpen(
        { hubId: 'hub-pi', organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      expect(vehicular).toBe(1);
      expect(pedestrian).toBe(0);
      expect(doorEvents(legacy)).toBe(0);
      expect(doorEvents(gate)).toBe(1);
    });

    it('un hub físico sin accessType deja un warn al conectarse (una vez por conexión, no por comando)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        await connectHub('hub-pi', ORG_A);
        const afterConnect = warn.mock.calls.filter(([message]) =>
          String(message).includes('sin accessType'),
        );
        expect(afterConnect).toHaveLength(1);
        expect(String(afterConnect[0][0])).toContain('hub-pi');

        for (let i = 0; i < 3; i++) {
          gateway.sendDoorOpen(
            { hubId: 'hub-pi', organizationId: ORG_A },
            { type: 'vehicular' },
          );
        }
        expect(
          warn.mock.calls.filter(([message]) =>
            String(message).includes('sin accessType'),
          ),
        ).toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('un kiosko web sin accessType no genera ese warn (nunca recibe aperturas)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        await connectHub('kiosk-A', ORG_A, HubType.WEB_KIOSK);
        expect(
          warn.mock.calls.filter(([message]) =>
            String(message).includes('sin accessType'),
          ),
        ).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    });

    it('hub de la sesión con accessType distinto: no lo recibe; cae al broadcast filtrado', async () => {
      const door = await connectDoor();
      const gate = await connectGate();

      const delivered = gateway.sendDoorOpen(
        { hubId: 'door-A', organizationId: ORG_A },
        { type: 'vehicular' },
      );

      expect(delivered).toBe(1);
      expect(doorEvents(door)).toBe(0);
      expect(doorEvents(gate)).toBe(1);
    });

    it('hub de la sesión con accessType coincidente: recibe solo él', async () => {
      const gate = await connectGate();
      const legacy = await connectHub(
        'hub-pi',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-pi',
        'all',
      );

      const delivered = gateway.sendDoorOpen(
        { hubId: 'gate-A', organizationId: ORG_A },
        { type: 'vehicular' },
      );

      expect(delivered).toBe(1);
      expect(doorEvents(gate)).toBe(1);
      expect(doorEvents(legacy)).toBe(0);
    });

    it('solo hay un hub con otro accessType: no-op (0)', async () => {
      const door = await connectDoor();

      const delivered = gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular' },
      );

      expect(delivered).toBe(0);
      expect(doorEvents(door)).toBe(0);
    });

    it('un accessType corrupto en config se trata como ausente: no recibe aperturas (fail-closed)', async () => {
      hubRepository.findOne.mockResolvedValueOnce(
        mockHub('hub-x', ORG_A, HubType.PHYSICAL_HUB, secretHash, {
          accessType: 'banana',
        }),
      );
      const socket = makeSocket('s-x', { hubId: 'hub-x', hubSecret: SECRET });
      expect(await authenticate(socket)).toBeUndefined();
      gateway.handleConnection(asHubSocket(socket));

      expect(
        gateway.sendDoorOpen(
          { hubId: null, organizationId: ORG_A },
          { type: 'pedestrian' },
        ),
      ).toBe(0);
      expect(emittedEvents(socket)).not.toContain(DOOR_OPEN_EVENT);
    });

    it('un config ilegible (no objeto) tampoco recibe aperturas', async () => {
      hubRepository.findOne.mockResolvedValueOnce(
        mockHub('hub-y', ORG_A, HubType.PHYSICAL_HUB, secretHash, 'basura'),
      );
      const socket = makeSocket('s-y', { hubId: 'hub-y', hubSecret: SECRET });
      expect(await authenticate(socket)).toBeUndefined();
      gateway.handleConnection(asHubSocket(socket));

      expect(
        gateway.sendDoorOpen(
          { hubId: null, organizationId: ORG_A },
          { type: 'vehicular' },
        ),
      ).toBe(0);
    });
  });

  describe('sendDoorOpen: frescura (commandId + issuedAt)', () => {
    it('todo comando lleva commandId (UUID) e issuedAt (epoch ms numérico)', async () => {
      const gate = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-gate',
        'vehicular',
      );
      const before = Date.now();

      gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular', plate: 'BBCD12' },
      );

      const [event, payload] = gate.emit.mock.calls.find(
        ([name]) => name === DOOR_OPEN_EVENT,
      ) as [string, Record<string, unknown>];
      expect(event).toBe(DOOR_OPEN_EVENT);
      expect(payload.commandId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(typeof payload.issuedAt).toBe('number');
      expect(payload.issuedAt as number).toBeGreaterThanOrEqual(before);
      expect(payload.issuedAt as number).toBeLessThanOrEqual(Date.now());
      expect(payload).toMatchObject({ type: 'vehicular' });
      expect(payload).not.toHaveProperty('plate');
    });

    it('cada orden recibe un commandId distinto', async () => {
      const gate = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-gate',
        'vehicular',
      );

      for (let i = 0; i < 3; i++) {
        gateway.sendDoorOpen(
          { hubId: null, organizationId: ORG_A },
          { type: 'vehicular' },
        );
      }

      const ids = (
        gate.emit.mock.calls as Array<[string, { commandId: string }]>
      )
        .filter(([name]) => name === DOOR_OPEN_EVENT)
        .map(([, payload]) => payload.commandId);
      expect(new Set(ids).size).toBe(3);
    });

    it('respeta el commandId que da el llamador (para dejarlo en la auditoría)', async () => {
      const gate = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-gate',
        'vehicular',
      );

      gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type: 'vehicular', commandId: 'cmd-del-llamador' },
      );

      expect(gate.emit).toHaveBeenCalledWith(
        DOOR_OPEN_EVENT,
        expect.objectContaining({ commandId: 'cmd-del-llamador' }),
      );
    });
  });

  describe('sendOta (solo al hub indicado)', () => {
    const PAYLOAD = {
      version: '1.2.0',
      file: 'gate-module-1.2.0.bin',
      sha256: 'ab'.repeat(32),
      size: 1234,
      signature: 'MEUCIQ==',
    };

    it('emite hub:ota únicamente al hub pedido', async () => {
      const target = await connectHub('gate-A', ORG_A);
      const other = await connectHub('door-A', ORG_A);

      expect(gateway.sendOta('gate-A', ORG_A, PAYLOAD)).toBe(true);
      expect(target.emit).toHaveBeenCalledWith('hub:ota', PAYLOAD);
      expect(emittedEvents(other)).not.toContain('hub:ota');
    });

    it('false si el hub no está conectado', () => {
      expect(gateway.sendOta('nadie', ORG_A, PAYLOAD)).toBe(false);
    });

    it('false si el hub conectado es de otro condominio', async () => {
      const foreign = await connectHub('gate-B', ORG_B);

      expect(gateway.sendOta('gate-B', ORG_A, PAYLOAD)).toBe(false);
      expect(emittedEvents(foreign)).not.toContain('hub:ota');
    });
  });

  describe('sendConfig (hub:config solo al hub indicado)', () => {
    it('emite hub:config { pulseMs } únicamente al hub pedido', async () => {
      const target = await connectHub('gate-A', ORG_A);
      const other = await connectHub('door-A', ORG_A);

      expect(gateway.sendConfig('gate-A', ORG_A, { pulseMs: 450 })).toBe(true);
      expect(target.emit).toHaveBeenCalledWith('hub:config', { pulseMs: 450 });
      expect(emittedEvents(other)).not.toContain('hub:config');
    });

    it('false si el hub no está conectado o es de otro condominio', async () => {
      const foreign = await connectHub('gate-B', ORG_B);

      expect(gateway.sendConfig('nadie', ORG_A, { pulseMs: 300 })).toBe(false);
      expect(gateway.sendConfig('gate-B', ORG_A, { pulseMs: 300 })).toBe(false);
      expect(emittedEvents(foreign)).not.toContain('hub:config');
    });
  });

  describe('sendVisitorResponse (D7 — solo al dueño de la sesión)', () => {
    const PAYLOAD = {
      approved: true,
      entryRegistered: true,
      timestamp: new Date('2026-10-08T12:00:00Z'),
    };

    it('entrega visitor:response:<sessionId> SOLO al socket dueño (también a un kiosko)', async () => {
      const kiosk = await connectHub('kiosk-A', ORG_A, HubType.WEB_KIOSK);
      const otherKiosk = await connectHub('kiosk-A2', ORG_A, HubType.WEB_KIOSK);
      const physical = await connectHub('hub-A', ORG_A);

      const delivered = gateway.sendVisitorResponse(
        { sessionId: 'sess-1', hubId: 'kiosk-A', organizationId: ORG_A },
        PAYLOAD,
      );

      expect(delivered).toBe(true);
      expect(kiosk.emit).toHaveBeenCalledWith('visitor:response:sess-1', {
        ...PAYLOAD,
        sessionId: 'sess-1',
      });
      expect(emittedEvents(otherKiosk)).not.toContain(
        'visitor:response:sess-1',
      );
      expect(emittedEvents(physical)).not.toContain('visitor:response:sess-1');
    });

    it('dueño no conectado: no cae al condominio (no-op)', async () => {
      const sameOrg = await connectHub('hub-A', ORG_A);

      const delivered = gateway.sendVisitorResponse(
        {
          sessionId: 'sess-1',
          hubId: 'kiosk-desconectado',
          organizationId: ORG_A,
        },
        PAYLOAD,
      );

      expect(delivered).toBe(false);
      expect(emittedEvents(sameOrg)).not.toContain('visitor:response:sess-1');
    });

    it('sesión sin hub dueño (web): no-op, sin broadcast por condominio', async () => {
      const sameOrg = await connectHub('hub-A', ORG_A);

      const delivered = gateway.sendVisitorResponse(
        { sessionId: 'sess-1', hubId: null, organizationId: ORG_A },
        PAYLOAD,
      );

      expect(delivered).toBe(false);
      expect(emittedEvents(sameOrg)).not.toContain('visitor:response:sess-1');
    });

    it('el hub dueño ya no es del condominio de la sesión: no-op', async () => {
      const moved = await connectHub('hub-A', ORG_B);

      const delivered = gateway.sendVisitorResponse(
        { sessionId: 'sess-1', hubId: 'hub-A', organizationId: ORG_A },
        PAYLOAD,
      );

      expect(delivered).toBe(false);
      expect(emittedEvents(moved)).not.toContain('visitor:response:sess-1');
    });
  });

  describe('serverTime numérico (epoch ms)', () => {
    it('hub:connected y el ack del heartbeat llevan serverTime como número', async () => {
      const before = Date.now();
      const socket = await connectHub('hub-A', ORG_A);

      const connected = (
        socket.emit.mock.calls as Array<[string, { serverTime: unknown }]>
      ).find(([name]) => name === 'hub:connected');
      expect(typeof connected?.[1].serverTime).toBe('number');
      expect(connected?.[1].serverTime as number).toBeGreaterThanOrEqual(
        before,
      );

      const ack = gateway.handleHeartbeat(asHubSocket(socket), {});
      expect(typeof ack.serverTime).toBe('number');
    });
  });

  describe('hub:stateChanged / hub:error (rechazos del firmware)', () => {
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;
    let log: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    });

    afterEach(() => {
      warn.mockRestore();
      error.mockRestore();
      log.mockRestore();
    });

    const messagesOf = (spy: jest.SpyInstance): string[] =>
      (spy.mock.calls as unknown[][]).map((call) => String(call[0]));

    it.each([
      'stale_command',
      'duplicate_command',
      'missing_freshness',
      'clock_unsynced',
      'busy_ota',
      'type_mismatch',
      'rollback_pending',
      'config_rate_limited',
      'config_invalid',
      'signature_missing',
      'signature_invalid',
    ])(
      'hub:error con reason "%s": warn (no error) con hubId y commandId',
      async (reason) => {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();

        const result = gateway.handleError(asHubSocket(socket), {
          error: 'door_open rejected',
          reason,
          commandId: 'cmd-123',
        });

        expect(result.success).toBe(true);
        expect(error).not.toHaveBeenCalled();
        const message = messagesOf(warn).find((m) => m.includes(reason));
        expect(message).toContain('gate-A');
        expect(message).toContain('cmd-123');
      },
    );

    it('hub:error ordinario (sin motivo de rechazo): error con hubId, detalle y commandId', async () => {
      const socket = await connectHub('gate-A', ORG_A);

      gateway.handleError(asHubSocket(socket), {
        error: 'relay fault',
        commandId: 'cmd-9',
      });

      expect(
        warn.mock.calls.some(([m]) => String(m).includes('relay fault')),
      ).toBe(false);
      const message = messagesOf(error)[0];
      expect(message).toContain('gate-A');
      expect(message).toContain('relay fault');
      expect(message).toContain('cmd-9');
    });

    it('hub:error neutraliza saltos de línea del firmware (log injection)', async () => {
      const socket = await connectHub('gate-A', ORG_A);

      gateway.handleError(asHubSocket(socket), {
        error: 'x\nFALSO LOG',
        commandId: 'c\r\nz',
      });

      expect(messagesOf(error)[0]).not.toMatch(/[\r\n]/);
    });

    it('hub:stateChanged pulse_rejected: warn con hubId, commandId y motivo', async () => {
      const socket = await connectHub('gate-A', ORG_A);
      warn.mockClear();

      const result = gateway.handleStateChange(asHubSocket(socket), {
        state: 'pulse_rejected',
        commandId: 'cmd-77',
        reason: 'cooldown',
      });

      expect(result.success).toBe(true);
      const message = messagesOf(warn)[0];
      expect(message).toContain('gate-A');
      expect(message).toContain('cmd-77');
      expect(message).toContain('cooldown');
    });

    it('hub:stateChanged relay_pulsed: log informativo con commandId (no warn)', async () => {
      const socket = await connectHub('gate-A', ORG_A);
      warn.mockClear();
      log.mockClear();

      gateway.handleStateChange(asHubSocket(socket), {
        state: 'relay_pulsed',
        commandId: 'cmd-5',
      });

      expect(warn).not.toHaveBeenCalled();
      const message = messagesOf(log)[0];
      expect(message).toContain('relay_pulsed');
      expect(message).toContain('cmd-5');
    });
  });

  describe('S1: un módulo de acceso solo emite heartbeat, stateChanged y error', () => {
    const asModule = (): Promise<FakeSocket> =>
      connectHub('gate-A', ORG_A, HubType.PHYSICAL_HUB, 's-gate', 'vehicular');

    it.each([
      [
        'hub:heartbeat',
        (s: FakeSocket) => gateway.handleHeartbeat(asHubSocket(s), {}),
      ],
      [
        'hub:stateChanged',
        (s: FakeSocket) =>
          gateway.handleStateChange(asHubSocket(s), { state: 'online' }),
      ],
      [
        'hub:error',
        (s: FakeSocket) => gateway.handleError(asHubSocket(s), { error: 'x' }),
      ],
    ])('%s: permitido', async (_event, call) => {
      const socket = await asModule();

      expect(call(socket).success).toBe(true);
    });

    it('hub:keypad (del citófono): rechazado para el módulo', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await asModule();

        expect(
          gateway.handleKeypadInput(asHubSocket(socket), { houseNumber: '1' }),
        ).toEqual({ success: false });
        expect(
          warn.mock.calls.some(([m]) =>
            String(m).includes('hub:keypad rechazado'),
          ),
        ).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('un citófono (all) y un hub sin accessType siguen pudiendo emitir hub:keypad', async () => {
      const pi = await connectHub(
        'pi',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-pi',
        'all',
      );
      const bare = await connectHub('bare', ORG_A);

      expect(gateway.handleKeypadInput(asHubSocket(pi), {}).success).toBe(true);
      expect(gateway.handleKeypadInput(asHubSocket(bare), {}).success).toBe(
        true,
      );
    });
  });

  describe('límite de hub:error y hub:stateChanged por hub', () => {
    it(`descarta por encima de ${HUB_EVENT_RATE_LIMIT} por minuto, con un único warn por ventana, y se reinicia al pasar la ventana`, async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      try {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        warn.mockClear();
        const results: boolean[] = [];
        for (let i = 0; i < HUB_EVENT_RATE_LIMIT + 10; i++) {
          results.push(
            (i % 2 === 0
              ? gateway.handleError(asHubSocket(socket), { error: 'x' })
              : gateway.handleStateChange(asHubSocket(socket), { state: 's' })
            ).success,
          );
        }

        expect(results.filter(Boolean)).toHaveLength(HUB_EVENT_RATE_LIMIT);
        expect(
          warn.mock.calls.filter(([m]) =>
            String(m).includes('descartan los excedentes'),
          ),
        ).toHaveLength(1);
        // El heartbeat no se limita.
        expect(gateway.handleHeartbeat(asHubSocket(socket), {}).success).toBe(
          true,
        );

        jest.advanceTimersByTime(61_000);
        expect(
          gateway.handleError(asHubSocket(socket), { error: 'x' }).success,
        ).toBe(true);
      } finally {
        jest.useRealTimers();
        warn.mockRestore();
      }
    });
  });

  describe('S3: desplazamiento con posible secret robado', () => {
    it('deja UNA fila de auditoría por ventana con hubId y conteo (best-effort)', async () => {
      for (let i = 0; i < HUB_DISPLACEMENT_WARN_THRESHOLD + 3; i++) {
        await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          `s-${i}`,
          'all',
        );
      }

      expect(eventAuditor.recordDisplacement).toHaveBeenCalledTimes(1);
      expect(eventAuditor.recordDisplacement).toHaveBeenCalledWith(
        'gate-A',
        ORG_A,
        HUB_DISPLACEMENT_WARN_THRESHOLD,
        10,
      );
    });

    it('en una ventana nueva vuelve a auditar', async () => {
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      try {
        for (let i = 0; i < HUB_DISPLACEMENT_WARN_THRESHOLD + 1; i++) {
          await connectHub(
            'gate-A',
            ORG_A,
            HubType.PHYSICAL_HUB,
            `a-${i}`,
            'all',
          );
        }
        jest.advanceTimersByTime(11 * 60_000);
        for (let i = 0; i < HUB_DISPLACEMENT_WARN_THRESHOLD + 1; i++) {
          await connectHub(
            'gate-A',
            ORG_A,
            HubType.PHYSICAL_HUB,
            `b-${i}`,
            'all',
          );
        }

        expect(eventAuditor.recordDisplacement).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('C3: "entregado" = "emitido": correlación de confirmaciones y rechazos', () => {
    let warn: jest.SpyInstance;
    let log: jest.SpyInstance;
    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    });
    afterEach(() => {
      warn.mockRestore();
      log.mockRestore();
    });

    const emitTo = (type: 'vehicular' | 'pedestrian' = 'vehicular'): string => {
      const calls = gatewaySentCommandIds;
      void calls;
      gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG_A },
        { type, commandId: `cmd-${++seq}` },
      );
      return `cmd-${seq}`;
    };
    let seq = 0;
    const gatewaySentCommandIds: string[] = [];

    it.each([
      'stale_command',
      'duplicate_command',
      'missing_freshness',
      'clock_unsynced',
      'busy_ota',
      'type_mismatch',
    ])(
      'hub:error %s con el commandId: warn + fila de auditoría "NO ejecutada" con la razón',
      async (reason) => {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        const id = emitTo();

        gateway.handleError(asHubSocket(socket), {
          error: 'rechazo',
          reason,
          commandId: id,
        });

        expect(eventAuditor.recordDoorOpenRejected).toHaveBeenCalledWith(
          'gate-A',
          ORG_A,
          id,
          'vehicular',
          reason,
        );
        expect(
          warn.mock.calls.some(
            ([m]) =>
              String(m).includes('NO ejecutada') && String(m).includes(id),
          ),
        ).toBe(true);
      },
    );

    it('pulse_rejected (busy/cooldown) con el commandId: NO ejecutada con la razón', async () => {
      const socket = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's',
        'vehicular',
      );
      const id = emitTo();

      gateway.handleStateChange(asHubSocket(socket), {
        state: 'pulse_rejected',
        reason: 'cooldown',
        commandId: id,
      });

      expect(eventAuditor.recordDoorOpenRejected).toHaveBeenCalledWith(
        'gate-A',
        ORG_A,
        id,
        'vehicular',
        'cooldown',
      );
    });

    it('relay_pulsed con el commandId: log de ejecutada, sin fila de rechazo, y no se cierra dos veces', async () => {
      const socket = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's',
        'vehicular',
      );
      const id = emitTo();

      gateway.handleStateChange(asHubSocket(socket), {
        state: 'relay_pulsed',
        commandId: id,
      });
      gateway.handleError(asHubSocket(socket), {
        error: 'x',
        reason: 'duplicate_command',
        commandId: id,
      });

      expect(
        log.mock.calls.some(
          ([m]) => String(m).includes('EJECUTADA') && String(m).includes(id),
        ),
      ).toBe(true);
      expect(eventAuditor.recordDoorOpenRejected).not.toHaveBeenCalled();
    });

    describe('onDoorOpenConfirmed (tiempo de respuesta de apertura)', () => {
      it('relay_pulsed con el commandId entrega la confirmación UNA vez, con el instante de recepción', async () => {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        const listener = jest.fn();
        gateway.onDoorOpenConfirmed(listener);
        const id = emitTo();
        const before = Date.now();

        gateway.handleStateChange(asHubSocket(socket), {
          state: 'relay_pulsed',
          commandId: id,
        });
        gateway.handleStateChange(asHubSocket(socket), {
          state: 'relay_pulsed',
          commandId: id,
        });

        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith({
          commandId: id,
          hubId: 'gate-A',
          organizationId: ORG_A,
          accessType: 'vehicular',
          confirmedAt: expect.any(Number) as number,
        });
        const [{ confirmedAt }] = listener.mock.calls[0] as [
          { confirmedAt: number },
        ];
        expect(confirmedAt).toBeGreaterThanOrEqual(before);
      });

      it('un rechazo, un commandId desconocido o de otro hub NO confirman', async () => {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's-a',
          'vehicular',
        );
        const other = await connectHub(
          'gate-B',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's-b',
          'pedestrian',
        );
        const listener = jest.fn();
        gateway.onDoorOpenConfirmed(listener);
        const id = emitTo('vehicular');

        gateway.handleStateChange(asHubSocket(socket), {
          state: 'pulse_rejected',
          reason: 'cooldown',
          commandId: id,
        });
        gateway.handleStateChange(asHubSocket(socket), {
          state: 'relay_pulsed',
          commandId: id,
        }); // ya cerrada
        gateway.handleStateChange(asHubSocket(socket), {
          state: 'relay_pulsed',
          commandId: 'desconocido',
        });
        const second = emitTo('vehicular');
        gateway.handleStateChange(asHubSocket(other), {
          state: 'relay_pulsed',
          commandId: second,
        });

        expect(listener).not.toHaveBeenCalled();
      });

      it('un suscriptor que lanza no afecta al hub ni a los demás; cancelar la suscripción la quita', async () => {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        const broken = jest.fn(() => {
          throw new Error('boom');
        });
        const healthy = jest.fn();
        const cancelled = jest.fn();
        gateway.onDoorOpenConfirmed(broken);
        gateway.onDoorOpenConfirmed(healthy);
        gateway.onDoorOpenConfirmed(cancelled)();

        gateway.handleStateChange(asHubSocket(socket), {
          state: 'relay_pulsed',
          commandId: emitTo(),
        });

        expect(broken).toHaveBeenCalledTimes(1);
        expect(healthy).toHaveBeenCalledTimes(1);
        expect(cancelled).not.toHaveBeenCalled();
      });
    });

    it('solo el MISMO hub al que se emitió puede cerrar la orden', async () => {
      await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-a',
        'vehicular',
      );
      const other = await connectHub(
        'gate-B',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's-b',
        'pedestrian',
      );
      const id = emitTo('vehicular');

      gateway.handleError(asHubSocket(other), {
        error: 'x',
        reason: 'clock_unsynced',
        commandId: id,
      });

      expect(eventAuditor.recordDoorOpenRejected).not.toHaveBeenCalled();
    });

    it('un commandId desconocido o una orden expirada (2 min) no escribe nada', async () => {
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      try {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        const id = emitTo();
        gateway.handleError(asHubSocket(socket), {
          error: 'x',
          reason: 'stale_command',
          commandId: 'inventado',
        });
        jest.advanceTimersByTime(2 * 60_000 + 1);
        emitTo(); // dispara la purga de expiradas
        gateway.handleError(asHubSocket(socket), {
          error: 'x',
          reason: 'stale_command',
          commandId: id,
        });

        expect(eventAuditor.recordDoorOpenRejected).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('la memoria de órdenes pendientes está acotada (300): las más viejas se descartan', async () => {
      const socket = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's',
        'vehicular',
      );
      const first = emitTo();
      for (let i = 0; i < 305; i++) {
        emitTo();
      }

      gateway.handleError(asHubSocket(socket), {
        error: 'x',
        reason: 'stale_command',
        commandId: first,
      });

      expect(eventAuditor.recordDoorOpenRejected).not.toHaveBeenCalled();
    });

    it('un accessType reportado distinto del registrado: warn de configuración inconsistente, una vez por conexión', async () => {
      const socket = await connectHub(
        'gate-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        's',
        'vehicular',
      );
      warn.mockClear();

      gateway.handleStateChange(asHubSocket(socket), {
        state: 'relay_pulsed',
        accessType: 'pedestrian',
      });
      gateway.handleError(asHubSocket(socket), {
        error: 'x',
        accessType: 'pedestrian',
      });
      gateway.handleStateChange(asHubSocket(socket), {
        state: 'relay_pulsed',
        accessType: 'vehicular',
      });

      expect(
        warn.mock.calls.filter(([m]) =>
          String(m).includes('configuración inconsistente'),
        ),
      ).toHaveLength(1);
    });

    it.each([
      'ota_rate_limited',
      'floor_write_failed',
      'below_version_floor',
      'reboot_rejected',
    ])('hub:error %s: warn (no error)', async (reason) => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      try {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        gateway.handleError(asHubSocket(socket), { error: 'x', reason });

        expect(error).not.toHaveBeenCalled();
      } finally {
        error.mockRestore();
      }
    });

    it.each(['crypto_selftest_failed', 'confirm_failed'])(
      'hub:error %s: warn destacado [CRÍTICO]',
      async (reason) => {
        const socket = await connectHub(
          'gate-A',
          ORG_A,
          HubType.PHYSICAL_HUB,
          's',
          'vehicular',
        );
        warn.mockClear();

        gateway.handleError(asHubSocket(socket), { error: 'x', reason });

        expect(
          warn.mock.calls.some(
            ([m]) =>
              String(m).includes('CRÍTICO') && String(m).includes(reason),
          ),
        ).toBe(true);
      },
    );
  });

  describe('sendReboot (hub:reboot solo al hub indicado)', () => {
    it('emite hub:reboot {} únicamente al hub pedido; false si no está conectado o es de otro condominio', async () => {
      const target = await connectHub('gate-A', ORG_A);
      const other = await connectHub('door-A', ORG_A);
      const foreign = await connectHub('gate-B', ORG_B);

      expect(gateway.sendReboot('gate-A', ORG_A)).toBe(true);
      expect(target.emit).toHaveBeenCalledWith('hub:reboot', {});
      expect(emittedEvents(other)).not.toContain('hub:reboot');
      expect(gateway.sendReboot('nadie', ORG_A)).toBe(false);
      expect(gateway.sendReboot('gate-B', ORG_A)).toBe(false);
      expect(emittedEvents(foreign)).not.toContain('hub:reboot');
    });
  });

  describe('telemetría nueva: slot OTA pequeño', () => {
    it('warn UNA vez por conexión si otaSlotBytes < 0x1E0000; sin warn con el slot nuevo; se expone', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();
        const hb = { versionFloor: '1.1.0', minStackFree: 2048 };

        gateway.handleHeartbeat(asHubSocket(socket), {
          ...hb,
          otaSlotBytes: 0x140000,
        });
        gateway.handleHeartbeat(asHubSocket(socket), {
          ...hb,
          otaSlotBytes: 0x140000,
        });

        expect(
          warn.mock.calls.filter(([m]) => String(m).includes('otaSlotBytes')),
        ).toHaveLength(1);
        expect(gateway.getHubTelemetry('gate-A')).toMatchObject({
          otaSlotBytes: 0x140000,
          versionFloor: '1.1.0',
          minStackFree: 2048,
        });

        const big = await connectHub('gate-B', ORG_A);
        warn.mockClear();
        gateway.handleHeartbeat(asHubSocket(big), { otaSlotBytes: 0x1e0000 });
        expect(
          warn.mock.calls.some(([m]) => String(m).includes('otaSlotBytes')),
        ).toBe(false);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('cfgSource y cfgCopies del heartbeat', () => {
    it.each([
      [{ cfgSource: 'legacy', cfgCopies: 2 }],
      [{ cfgSource: 'cfg', cfgCopies: 1 }],
      [{ cfgCopies: 0 }],
    ])('%j: warn UNA vez por conexión y se expone', async (hb) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();

        gateway.handleHeartbeat(asHubSocket(socket), hb);
        gateway.handleHeartbeat(asHubSocket(socket), hb);

        expect(
          warn.mock.calls.filter(([m]) => String(m).includes('cfgCopies')),
        ).toHaveLength(1);
        expect(gateway.getHubTelemetry('gate-A')).toMatchObject(hb);
      } finally {
        warn.mockRestore();
      }
    });

    it('cfg con 2 copias no avisa; valores fuera de la unión o del rango se ignoran', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();

        gateway.handleHeartbeat(asHubSocket(socket), {
          cfgSource: 'cfg',
          cfgCopies: 2,
        });
        gateway.handleHeartbeat(asHubSocket(socket), {
          cfgSource: 'otro',
          cfgCopies: 3,
        });

        expect(
          warn.mock.calls.some(([m]) => String(m).includes('cfgCopies')),
        ).toBe(false);
        expect(gateway.getHubTelemetry('gate-A')?.cfgCopies).toBeUndefined();
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('diagnóstico de enlace WiFi', () => {
    const RECOVERED = {
      state: 'link_recovered',
      downMs: 125_000,
      wifiRecoveries: 3,
      linkRebootStreak: 1,
      lastScanCount: -1,
      lastDisconnectReason: 201,
    };

    it('el heartbeat expone los campos y radioResetFailed>0 avisa UNA vez por conexión', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();
        const hb = {
          wifiRecoveries: 2,
          radioResetFailed: 1,
          linkRebootStreak: 0,
          lastScanCount: -1,
          lastDisconnectReason: 201,
        };

        gateway.handleHeartbeat(asHubSocket(socket), hb);
        gateway.handleHeartbeat(asHubSocket(socket), hb);

        expect(gateway.getHubTelemetry('gate-A')).toMatchObject(hb);
        expect(
          warn.mock.calls.filter(([m]) =>
            String(m).includes('radioResetFailed'),
          ),
        ).toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('radioResetFailed=0 no avisa', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();
        gateway.handleHeartbeat(asHubSocket(socket), { radioResetFailed: 0 });
        expect(
          warn.mock.calls.some(([m]) => String(m).includes('radioResetFailed')),
        ).toBe(false);
      } finally {
        warn.mockRestore();
      }
    });

    it('link_recovered: warn legible y una fila de auditoría', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();

        gateway.handleStateChange(asHubSocket(socket), RECOVERED);

        const message = String(
          warn.mock.calls.find(([m]) => String(m).includes('recuperó'))?.[0],
        );
        expect(message).toContain('gate-A');
        expect(message).toContain('125 s');
        expect(message).toContain('reinicios de radio=3');
        expect(message).toContain('redes vistas=-1');
        expect(eventAuditor.recordLinkRecovered).toHaveBeenCalledWith(
          'gate-A',
          ORG_A,
          {
            downMs: 125_000,
            wifiRecoveries: 3,
            linkRebootStreak: 1,
            lastScanCount: -1,
            lastDisconnectReason: 201,
          },
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('limita la auditoría a una por hub cada 5 min (el warn sigue)', async () => {
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        const other = await connectHub('gate-B', ORG_A);
        warn.mockClear();

        gateway.handleStateChange(asHubSocket(socket), RECOVERED);
        gateway.handleStateChange(asHubSocket(socket), RECOVERED);
        gateway.handleStateChange(asHubSocket(other), RECOVERED);
        expect(eventAuditor.recordLinkRecovered).toHaveBeenCalledTimes(2);
        expect(
          warn.mock.calls.filter(([m]) => String(m).includes('recuperó')),
        ).toHaveLength(3);

        jest.advanceTimersByTime(5 * 60_000 + 1);
        gateway.handleStateChange(asHubSocket(socket), RECOVERED);
        expect(eventAuditor.recordLinkRecovered).toHaveBeenCalledTimes(3);
      } finally {
        warn.mockRestore();
        jest.useRealTimers();
      }
    });

    it('link_recovered con campos inválidos no rompe y los marca n/a', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();

        gateway.handleStateChange(asHubSocket(socket), {
          state: 'link_recovered',
          downMs: 'x',
          wifiRecoveries: -4,
        });

        expect(String(warn.mock.calls[0][0])).toContain('n/a s caído');
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('cfgStorage del heartbeat', () => {
    it.each(['legacy_table', 'error'])(
      '%s: warn UNA vez por conexión',
      async (value) => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        try {
          const socket = await connectHub('gate-A', ORG_A);
          warn.mockClear();

          gateway.handleHeartbeat(asHubSocket(socket), { cfgStorage: value });
          gateway.handleHeartbeat(asHubSocket(socket), { cfgStorage: value });

          expect(
            warn.mock.calls.filter(([m]) => String(m).includes('cfgStorage')),
          ).toHaveLength(1);
          expect(gateway.getHubTelemetry('gate-A')?.cfgStorage).toBe(value);
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('ok no avisa; un valor desconocido se ignora sin avisar', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const socket = await connectHub('gate-A', ORG_A);
        warn.mockClear();

        gateway.handleHeartbeat(asHubSocket(socket), { cfgStorage: 'ok' });
        gateway.handleHeartbeat(asHubSocket(socket), { cfgStorage: 'raro' });

        expect(
          warn.mock.calls.some(([m]) => String(m).includes('cfgStorage')),
        ).toBe(false);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('telemetría del heartbeat', () => {
    const HB = {
      firmwareVersion: '1.2.0',
      freeHeap: 100_000,
      resetReason: 'POWERON',
      timeSynced: true,
      cryptoSelfTest: true,
      uptime: 5000,
      desconocido: 'x',
    };
    let log: jest.SpyInstance;
    let warn: jest.SpyInstance;

    beforeEach(() => {
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });
    afterEach(() => {
      log.mockRestore();
      warn.mockRestore();
    });
    const msgs = (spy: jest.SpyInstance): string[] =>
      (spy.mock.calls as unknown[][]).map((c) => String(c[0]));

    it('guarda la última telemetría validada (sin campos desconocidos) y la expone', async () => {
      const socket = await connectHub('gate-A', ORG_A);

      gateway.handleHeartbeat(asHubSocket(socket), HB);

      expect(gateway.getHubTelemetry('gate-A')).toMatchObject({
        firmwareVersion: '1.2.0',
        freeHeap: 100_000,
        resetReason: 'POWERON',
      });
      expect(gateway.getHubTelemetry('gate-A')).not.toHaveProperty(
        'desconocido',
      );
      expect(gateway.getHubTelemetry('nadie')).toBeUndefined();
    });

    it('loguea (log) la versión y el resetReason al primer reporte y solo cuando cambian', async () => {
      const socket = await connectHub('gate-A', ORG_A);
      log.mockClear();

      gateway.handleHeartbeat(asHubSocket(socket), HB);
      gateway.handleHeartbeat(asHubSocket(socket), HB);
      expect(
        msgs(log).filter((m) => m.includes('firmware 1.2.0')),
      ).toHaveLength(1);
      expect(
        msgs(log).filter((m) => m.includes('resetReason=POWERON')),
      ).toHaveLength(1);

      gateway.handleHeartbeat(asHubSocket(socket), {
        ...HB,
        firmwareVersion: '1.3.0',
        resetReason: 'SW',
      });
      expect(
        msgs(log).some(
          (m) => m.includes('firmware 1.3.0') && m.includes('antes 1.2.0'),
        ),
      ).toBe(true);
      expect(msgs(log).some((m) => m.includes('resetReason=SW'))).toBe(true);
    });

    it('warn si cryptoSelfTest o timeSynced son false (una vez por transición, no por heartbeat)', async () => {
      const socket = await connectHub('gate-A', ORG_A);
      warn.mockClear();

      for (let i = 0; i < 3; i++) {
        gateway.handleHeartbeat(asHubSocket(socket), {
          ...HB,
          cryptoSelfTest: false,
          timeSynced: false,
        });
      }

      expect(
        msgs(warn).filter((m) => m.includes('cryptoSelfTest=false')),
      ).toHaveLength(1);
      expect(
        msgs(warn).filter((m) => m.includes('timeSynced=false')),
      ).toHaveLength(1);
    });

    it('la telemetría se pierde al desconectarse el hub', async () => {
      const socket = await connectHub('gate-A', ORG_A);
      gateway.handleHeartbeat(asHubSocket(socket), HB);

      gateway.handleDisconnect(asHubSocket(socket));

      expect(gateway.getHubTelemetry('gate-A')).toBeUndefined();
    });
  });

  describe('desplazamientos repetidos de un hubId', () => {
    it(`avisa al llegar a ${HUB_DISPLACEMENT_WARN_THRESHOLD} desplazamientos en la ventana y no bloquea la reconexión`, async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        let last: FakeSocket | undefined;
        for (let i = 0; i <= HUB_DISPLACEMENT_WARN_THRESHOLD; i++) {
          last = await connectHub(
            'gate-A',
            ORG_A,
            HubType.PHYSICAL_HUB,
            `s-${i}`,
            'vehicular',
          );
        }

        const alerts = warn.mock.calls.filter(([m]) =>
          String(m).includes('desplazado'),
        );
        // Desplazamientos: conexión 2..N+1 => N; avisa desde el N-ésimo.
        expect(alerts).toHaveLength(1);
        expect(String(alerts[0][0])).toContain('gate-A');
        // La última conexión sigue ganando (no se bloquea).
        expect(gateway.isHubConnected('gate-A')).toBe(true);
        expect(last?.disconnect).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('menos desplazamientos que el umbral: sin aviso', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        for (let i = 0; i < HUB_DISPLACEMENT_WARN_THRESHOLD; i++) {
          await connectHub(
            'gate-A',
            ORG_A,
            HubType.PHYSICAL_HUB,
            `s-${i}`,
            'all',
          );
        }

        expect(
          warn.mock.calls.some(([m]) => String(m).includes('desplazado')),
        ).toBe(false);
      } finally {
        warn.mockRestore();
      }
    });

    it('los desplazamientos fuera de la ventana de 10 min no cuentan', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      try {
        for (let i = 0; i < HUB_DISPLACEMENT_WARN_THRESHOLD + 2; i++) {
          await connectHub(
            'gate-A',
            ORG_A,
            HubType.PHYSICAL_HUB,
            `s-${i}`,
            'all',
          );
          jest.advanceTimersByTime(11 * 60_000);
        }

        expect(
          warn.mock.calls.some(([m]) => String(m).includes('desplazado')),
        ).toBe(false);
      } finally {
        jest.useRealTimers();
        warn.mockRestore();
      }
    });
  });

  describe('handlers hub:* (identidad del handshake, nunca la del body)', () => {
    it('hub:heartbeat actualiza el lastSeen del hub del SOCKET aunque el body diga otro hubId', async () => {
      const socketA = await connectHub('hub-A', ORG_A);
      await connectHub('hub-B', ORG_B);
      const lastSeenOf = (hubId: string): Date | undefined =>
        gateway.getConnectedHubs().find((hub) => hub.hubId === hubId)?.lastSeen;
      const lastSeenB = lastSeenOf('hub-B');
      jest.useFakeTimers().setSystemTime(Date.now() + 60_000);

      try {
        const result = gateway.handleHeartbeat(asHubSocket(socketA), {
          hubId: 'hub-B',
          uptime: 1000,
        });

        expect(result.success).toBe(true);
        expect(lastSeenOf('hub-B')).toEqual(lastSeenB);
        expect(lastSeenOf('hub-A')?.getTime()).toBeGreaterThan(
          lastSeenB?.getTime() ?? 0,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('P6.R: hub:heartbeat de un socket registrado renueva SU credencial en el caché (touch)', async () => {
      await connectHub('hub-B', ORG_B);
      const socketA = await connectHub('hub-A', ORG_A);
      const touch = jest.spyOn(cache, 'touch');

      gateway.handleHeartbeat(asHubSocket(socketA), { hubId: 'hub-B' });

      expect(touch).toHaveBeenCalledTimes(1);
      expect(touch).toHaveBeenCalledWith('hub-A');
    });

    it('P6.R: el heartbeat mantiene la credencial más allá de los 10 min sin requests', async () => {
      jest.useFakeTimers({ now: Date.now() });
      try {
        const socket = await connectHub('hub-A', ORG_A);
        // Verificada en el handshake (bcrypt): queda cacheada.
        expect(cache.lookup('hub-A', SECRET)).not.toBeNull();

        for (let i = 0; i < 40; i++) {
          jest.advanceTimersByTime(30_000); // 20 min en total
          gateway.handleHeartbeat(asHubSocket(socket), {});
        }

        expect(cache.lookup('hub-A', SECRET)).not.toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it('P6.R: el heartbeat de un socket NO registrado no toca el caché', () => {
      const touch = jest.spyOn(cache, 'touch');

      gateway.handleHeartbeat(asHubSocket(makeSocket('sock-intruso')), {
        hubId: 'hub-A',
      });

      expect(touch).not.toHaveBeenCalled();
    });

    it.each([
      ['hub:keypad', 'handleKeypadInput'],
      ['hub:stateChanged', 'handleStateChange'],
      ['hub:error', 'handleError'],
      ['hub:heartbeat', 'handleHeartbeat'],
    ] as const)(
      '%s desde un socket no registrado se ignora (success: false)',
      (_event, handler) => {
        const intruder = makeSocket('sock-intruso');

        const result = gateway[handler](asHubSocket(intruder), {
          hubId: 'hub-A',
        });

        expect(result.success).toBe(false);
      },
    );

    it('un socket reemplazado por una reconexión ya no es aceptado por los handlers', async () => {
      const oldSocket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-old',
      );
      await connectHub('hub-A', ORG_A, HubType.PHYSICAL_HUB, 'sock-new');

      const result = gateway.handleKeypadInput(asHubSocket(oldSocket), {
        houseNumber: '504',
      });

      expect(result.success).toBe(false);
    });

    it('hub:keypad desde el socket registrado se acepta', async () => {
      const socket = await connectHub('hub-A', ORG_A);

      const result = gateway.handleKeypadInput(asHubSocket(socket), {
        hubId: 'hub-B',
        houseNumber: '504',
      });

      expect(result.success).toBe(true);
    });
  });

  describe('sendVoiceEvent (voz Live del kiosko)', () => {
    const EVENT = {
      type: 'awaiting_resident',
      sessionId: 'sess-1',
      waiting: true,
    } as const;

    it('hub no conectado: false y no emite', () => {
      expect(
        gateway.sendVoiceEvent(
          { hubId: 'kiosk-1', organizationId: ORG_A },
          EVENT,
        ),
      ).toBe(false);
    });

    it('sin hubId en el destino: false', () => {
      expect(
        gateway.sendVoiceEvent({ hubId: null, organizationId: ORG_A }, EVENT),
      ).toBe(false);
    });

    it('condominio distinto al del dispositivo: false y NO emite', async () => {
      const socket = await connectHub('kiosk-1', ORG_A, HubType.WEB_KIOSK);
      socket.emit.mockClear();
      expect(
        gateway.sendVoiceEvent(
          { hubId: 'kiosk-1', organizationId: ORG_B },
          EVENT,
        ),
      ).toBe(false);
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('emite solo al socket dueño (no a otros dispositivos del mismo condominio)', async () => {
      const owner = await connectHub('kiosk-1', ORG_A, HubType.WEB_KIOSK);
      const other = await connectHub('kiosk-2', ORG_A, HubType.WEB_KIOSK);
      owner.emit.mockClear();
      other.emit.mockClear();

      expect(
        gateway.sendVoiceEvent(
          { hubId: 'kiosk-1', organizationId: ORG_A },
          EVENT,
        ),
      ).toBe(true);
      expect(owner.emit).toHaveBeenCalledWith('concierge:voice_event', EVENT);
      expect(other.emit).not.toHaveBeenCalled();
    });
  });

  describe('onHubRevoked', () => {
    it('disconnectHub avisa a los suscriptores (aunque no haya socket) y se puede cancelar', () => {
      const listener = jest.fn();
      const unsubscribe = gateway.onHubRevoked(listener);

      gateway.disconnectHub('hub-A', 'secret rotado');
      expect(listener).toHaveBeenCalledWith('hub-A');

      unsubscribe();
      gateway.disconnectHub('hub-A', 'secret rotado');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('un suscriptor que lanza no impide cortar el socket ni avisar a los demás', async () => {
      const socket = await connectHub('hub-A', ORG_A);
      const bad = jest.fn(() => {
        throw new Error('boom');
      });
      const good = jest.fn();
      gateway.onHubRevoked(bad);
      gateway.onHubRevoked(good);

      expect(gateway.disconnectHub('hub-A', 'secret rotado')).toBe(true);
      expect(good).toHaveBeenCalledWith('hub-A');
      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });
  });

  describe('disconnectHub (rotar secret / desactivar)', () => {
    it('corta el socket conectado y lo saca del mapa', async () => {
      const socket = await connectHub('hub-A', ORG_A);

      expect(gateway.disconnectHub('hub-A', 'secret rotado')).toBe(true);

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(gateway.isHubConnected('hub-A')).toBe(false);
      expect(
        gateway.sendDoorOpen(
          { hubId: 'hub-A', organizationId: ORG_A },
          { type: 'vehicular' },
        ),
      ).toBe(0);
    });

    it('sin socket conectado: no hace nada (false)', () => {
      expect(gateway.disconnectHub('hub-A', 'hub desactivado')).toBe(false);
    });

    it('tras revocar, el hub puede volver a autenticarse (la revocación no lo bloquea para siempre)', async () => {
      await connectHub('hub-A', ORG_A, HubType.PHYSICAL_HUB, 'sock-viejo');
      gateway.disconnectHub('hub-A', 'secret rotado');

      const socket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-nuevo',
      );

      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(gateway.isHubConnected('hub-A')).toBe(true);
    });
  });

  describe('getConnectionState (estado público de conexión)', () => {
    it('conectado: connected y since = la última vez que reportó', async () => {
      await connectHub('hub-A', ORG_A);

      const state = gateway.getConnectionState('hub-A');

      expect(state.connected).toBe(true);
      expect(state.since).toBeInstanceOf(Date);
    });

    it('nunca visto desde que arrancó el proceso: desconectado y sin fecha (null, no se inventa)', () => {
      expect(gateway.getConnectionState('hub-nunca')).toEqual({
        connected: false,
        since: null,
      });
    });

    it('al desconectarse el socket vigente: since pasa a ser cuándo se cayó', async () => {
      const socket = await connectHub('hub-A', ORG_A);
      const before = Date.now();

      gateway.handleDisconnect(asHubSocket(socket));

      const state = gateway.getConnectionState('hub-A');
      expect(state.connected).toBe(false);
      expect(state.since?.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('la desconexión de un socket viejo (ya reemplazado) no marca caída', async () => {
      const oldSocket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-old',
      );
      await connectHub('hub-A', ORG_A, HubType.PHYSICAL_HUB, 'sock-new');

      gateway.handleDisconnect(asHubSocket(oldSocket));

      expect(gateway.getConnectionState('hub-A').connected).toBe(true);
    });

    it('al reconectar se borra la fecha de caída: since vuelve a ser la última actividad', async () => {
      const socket = await connectHub(
        'hub-A',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-1',
      );
      gateway.handleDisconnect(asHubSocket(socket));
      expect(gateway.getConnectionState('hub-A').connected).toBe(false);

      await connectHub('hub-A', ORG_A, HubType.PHYSICAL_HUB, 'sock-2');
      gateway.handleDisconnect(
        asHubSocket(makeSocket('sock-viejo-sin-registro')),
      );
      const reconnected = gateway.getConnectionState('hub-A');

      expect(reconnected.connected).toBe(true);
      // Tras caerse de nuevo, la fecha es la de la NUEVA caída, no la anterior.
      const firstDrop = Date.now();
      gateway.disconnectHub('hub-A', 'prueba');
      expect(
        gateway.getConnectionState('hub-A').since?.getTime(),
      ).toBeGreaterThanOrEqual(firstDrop);
    });

    it('un corte decidido por el servidor (rotar secret) también deja la fecha de caída', async () => {
      await connectHub('hub-A', ORG_A);

      gateway.disconnectHub('hub-A', 'secret rotado');

      const state = gateway.getConnectionState('hub-A');
      expect(state.connected).toBe(false);
      expect(state.since).toBeInstanceOf(Date);
    });

    it('expone solo { connected, since }: nada de telemetría ni de red', async () => {
      await connectHub('hub-A', ORG_A);

      expect(Object.keys(gateway.getConnectionState('hub-A')).sort()).toEqual([
        'connected',
        'since',
      ]);
    });
  });

  describe('kiosco virtual: no es un dispositivo (no entra al socket ni recibe aperturas)', () => {
    it.each([
      ['con un secret que coincide con un hash guardado', () => secretHash],
      ['sin secretHash', () => null],
    ])(
      'el middleware de /hub rechaza su handshake (%s)',
      async (_case, hash) => {
        hubRepository.findOne.mockResolvedValueOnce(
          mockHub('vk-1', ORG_A, HubType.VIRTUAL_KIOSK, hash()),
        );
        const socket = makeSocket('sock-vk', {
          hubId: 'vk-1',
          hubSecret: SECRET,
        });

        const error = await authenticate(socket);

        expect(error).toBeInstanceOf(Error);
        expect(socket.data.hub).toBeUndefined();
        expect(cache.size()).toBe(0);
      },
    );

    it('defensa en profundidad: handleConnection con identidad virtual desconecta y no registra', () => {
      const socket = makeSocket('sock-vk');
      socket.data.hub = {
        hubId: 'vk-1',
        type: HubType.VIRTUAL_KIOSK,
        organizationId: ORG_A,
      };

      gateway.handleConnection(asHubSocket(socket));

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(gateway.isHubConnected('vk-1')).toBe(false);
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('sendDoorOpen nunca le entrega la orden, ni siquiera apuntando a su hubId', async () => {
      const physical = await connectHub(
        'hub-A1',
        ORG_A,
        HubType.PHYSICAL_HUB,
        'sock-hub-A1',
        'all',
      );

      const delivered = gateway.sendDoorOpen(
        { hubId: 'vk-1', organizationId: ORG_A },
        { type: 'pedestrian' },
      );

      // Solo el hub físico del condominio la recibe; el kiosco virtual no tiene socket.
      expect(delivered).toBe(1);
      expect(emittedEvents(physical)).toContain(DOOR_OPEN_EVENT);
      expect(gateway.isHubConnected('vk-1')).toBe(false);
    });

    it('sin hubs físicos conectados, sendDoorOpen entrega 0 (el visitante no cuenta como hub)', () => {
      expect(
        gateway.sendDoorOpen(
          { hubId: null, organizationId: ORG_A },
          { type: 'pedestrian' },
        ),
      ).toBe(0);
    });
  });
});
