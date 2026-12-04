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
import { HubEventAuditor } from './hub-event-auditor';
import { anyNumber, anyString } from '../test-utils/matchers';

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
          provide: HubEventAuditor,
          useValue: { recordDisplacement: jest.fn() },
        },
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
      expect.objectContaining({
        hubId: 'gate-A',
        // Epoch en ms (número): el firmware valida la frescura con él.
        serverTime: anyNumber(),
      }),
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
      {
        type: 'vehicular',
        commandId: anyString(),
        issuedAt: anyNumber(),
      },
    ]);
    expect(door.eventsNamed(DOOR_OPEN_EVENT)).toEqual([
      {
        type: 'pedestrian',
        commandId: anyString(),
        issuedAt: anyNumber(),
      },
    ]);
  });

  it('hub:ota llega solo al módulo indicado', async () => {
    const gate = await connectModule('gate-A');
    const door = await connectModule('door-A');
    const payload = {
      version: '1.2.0',
      file: 'gate-module-1.2.0.bin',
      sha256: 'ab'.repeat(32),
      size: 1234,
      signature: 'MEUCIQ==',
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
  it('heartbeat con id de ack: responde { success, serverTime } con serverTime numérico (epoch ms) y guarda la telemetría', async () => {
    const gate = await connectModule('gate-A');
    const before = Date.now();

    const ack = (await gate.emitWithAck(
      'hub:heartbeat',
      {
        uptime: 60_000,
        firmwareVersion: '1.2.0',
        freeHeap: 150_000,
        timeSynced: true,
      },
      '/hub',
    )) as { success: boolean; serverTime: unknown };

    expect(ack.success).toBe(true);
    expect(typeof ack.serverTime).toBe('number');
    expect(ack.serverTime as number).toBeGreaterThanOrEqual(before);
    expect(gateway.getHubTelemetry('gate-A')).toMatchObject({
      firmwareVersion: '1.2.0',
      freeHeap: 150_000,
    });
  });

  it('S1: un módulo de acceso no puede emitir hub:keypad (ack success:false) pero sí hub:error', async () => {
    const gate = await connectModule('gate-A');

    await expect(
      gate.emitWithAck('hub:keypad', { houseNumber: '1' }, '/hub'),
    ).resolves.toEqual({ success: false });
    await expect(
      gate.emitWithAck(
        'hub:error',
        { error: 'x', reason: 'stale_command' },
        '/hub',
      ),
    ).resolves.toEqual({ success: true });
  });

  it('reconexión last-wins: el socket anterior se cierra y la orden llega solo al nuevo', async () => {
    const first = await connectModule('gate-A');
    const second = await connectModule('gate-A');

    await first.waitForClose();
    expect(
      gateway.sendDoorOpen(
        { hubId: null, organizationId: ORG },
        { type: 'vehicular' },
      ),
    ).toBe(1);
    await second.waitForEvent(DOOR_OPEN_EVENT);
    expect(first.eventsNamed(DOOR_OPEN_EVENT)).toEqual([]);
  });

  it('rotar el secret (disconnectHub) corta el socket conectado', async () => {
    const gate = await connectModule('gate-A');

    expect(gateway.disconnectHub('gate-A', 'secret rotado')).toBe(true);

    await gate.waitForClose();
    expect(gateway.isHubConnected('gate-A')).toBe(false);
  });
});
