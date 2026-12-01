import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hashPassword } from '../auth/utils/auth.util';
import { VigiliaIoAdapter } from '../common/websocket/vigilia-io.adapter';
import { RawSocketIoClient } from '../test-utils/socket-io-raw-client';
import { Hub, HubType } from './entities/hub.entity';
import {
  DOOR_OPEN_EVENT,
  HUB_OTA_EVENT,
  HUB_WS_UNAUTHORIZED_ERROR,
  HubGateway,
} from './hub.gateway';
import { HubAuthFailureLimiter } from './hub-auth-failure-limiter';
import { HubCredentialCache } from './hub-credential-cache';

const ORG = '11111111-1111-4111-8111-111111111111';
const SECRET = 'secret-del-modulo-esp32';

/**
 * Handshake EXACTO de un módulo ESP32 contra el gateway REAL: engine.io v4 por
 * WebSocket directo (`transport=websocket`, sin `Origin`, como un cliente
 * embebido), CONNECT de socket.io al namespace `/hub` con
 * `auth = { hubId, hubSecret }`, y órdenes `hub:door_open` / `hub:ota` por el
 * socket. El repositorio de `Hub` es un fake en memoria (bcrypt real).
 */
describe('HubGateway — handshake y enrutamiento de un módulo ESP32 (servidor real)', () => {
  let app: INestApplication;
  let gateway: HubGateway;
  let port: number;
  const openClients: RawSocketIoClient[] = [];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    const secretHash = await hashPassword(SECRET);
    const hubs: Record<string, Hub> = {
      'gate-A': {
        hubId: 'gate-A',
        organizationId: ORG,
        type: HubType.PHYSICAL_HUB,
        secretHash,
        active: true,
        config: { accessType: 'vehicular' },
      } as Hub,
      'door-A': {
        hubId: 'door-A',
        organizationId: ORG,
        type: HubType.PHYSICAL_HUB,
        secretHash,
        active: true,
        config: { accessType: 'pedestrian' },
      } as Hub,
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        HubGateway,
        HubAuthFailureLimiter,
        HubCredentialCache,
        {
          provide: getRepositoryToken(Hub),
          useValue: {
            findOne: jest.fn(({ where }: { where: { hubId: string } }) =>
              Promise.resolve(hubs[where.hubId] ?? null),
            ),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useWebSocketAdapter(
      new VigiliaIoAdapter(app, ['http://localhost:5173']),
    );
    await app.listen(0, '127.0.0.1');
    port = ((app.getHttpServer() as HttpServer).address() as AddressInfo).port;
    gateway = app.get(HubGateway);
  });

  afterEach(() => {
    for (const client of openClients.splice(0)) {
      client.close();
    }
  });

  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  /** Lo que hace el firmware: WS directo + CONNECT `/hub` con auth. */
  async function connectModule(
    hubId: string,
    hubSecret: string = SECRET,
  ): Promise<RawSocketIoClient> {
    const opened = await RawSocketIoClient.open(port);
    if (!opened.ok) {
      throw new Error(`Upgrade rechazado (${opened.status})`);
    }
    openClients.push(opened.client);
    const result = await opened.client.connectNamespace('/hub', {
      hubId,
      hubSecret,
    });
    if (!result.ok) {
      throw new Error(`CONNECT rechazado: ${result.message}`);
    }
    await opened.client.waitForEvent('hub:connected');
    return opened.client;
  }

  it('credenciales válidas: CONNECT aceptado y hub:connected con su hubId', async () => {
    const gate = await connectModule('gate-A');

    expect(gate.eventsNamed('hub:connected')).toEqual([
      expect.objectContaining({ hubId: 'gate-A' }),
    ]);
    expect(gateway.isHubConnected('gate-A')).toBe(true);
  });

  it('secret incorrecto: connect_error "unauthorized" y el hub no queda registrado', async () => {
    const opened = await RawSocketIoClient.open(port);
    if (!opened.ok) {
      throw new Error('Upgrade rechazado');
    }
    openClients.push(opened.client);

    const result = await opened.client.connectNamespace('/hub', {
      hubId: 'door-A',
      hubSecret: 'incorrecto',
    });

    expect(result).toEqual({ ok: false, message: HUB_WS_UNAUTHORIZED_ERROR });
    expect(gateway.isHubConnected('door-A')).toBe(false);
  });

  it('hub:door_open llega solo al módulo del acceso pedido (portón vs puerta)', async () => {
    const gate = await connectModule('gate-A');
    const door = await connectModule('door-A');

    expect(
      gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG },
        { type: 'vehicular', plate: 'BBCD12' },
      ),
    ).toBe(1);
    expect(
      gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG },
        { type: 'pedestrian' },
      ),
    ).toBe(1);

    // El orden por socket está garantizado: si hubiera llegado el vehicular a
    // la puerta, estaría antes que el peatonal.
    await door.waitForEvent(DOOR_OPEN_EVENT);
    await gate.waitForEvent(DOOR_OPEN_EVENT);
    expect(gate.eventsNamed(DOOR_OPEN_EVENT)).toEqual([
      { type: 'vehicular', plate: 'BBCD12' },
    ]);
    expect(door.eventsNamed(DOOR_OPEN_EVENT)).toEqual([{ type: 'pedestrian' }]);
  });

  it('hub:ota llega solo al módulo indicado', async () => {
    const gate = await connectModule('gate-A');
    const door = await connectModule('door-A');
    const payload = {
      version: '1.2.0',
      file: 'gate-module-1.2.0.bin',
      sha256: 'ab'.repeat(32),
      size: 1234,
    };

    expect(gateway.sendOta('gate-A', ORG, payload)).toBe(true);

    expect(await gate.waitForEvent(HUB_OTA_EVENT)).toEqual(payload);
    // Punto de sincronización en el otro socket: nada de OTA antes del door_open.
    gateway.sendDoorOpen(
      { hubId: null, organizationId: ORG },
      { type: 'pedestrian' },
    );
    await door.waitForEvent(DOOR_OPEN_EVENT);
    expect(door.eventsNamed(HUB_OTA_EVENT)).toEqual([]);
  });
});
