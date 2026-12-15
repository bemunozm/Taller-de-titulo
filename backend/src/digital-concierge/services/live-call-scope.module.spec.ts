import { Injectable, Logger, Scope } from '@nestjs/common';
import { ContextIdFactory } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { ToolDispatcherService } from '../../agent/tool-dispatcher.service';
import { ToolRegistryService } from '../../agent/tool-registry.service';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import { QRCodeService } from '../../common/services/qrcode.service';
import { SmsService } from '../../common/services/sms.service';
import { FamiliesService } from '../../families/families.service';
import { DoorOpenAuditor } from '../../hub/door-open-auditor';
import { HubGateway } from '../../hub/hub.gateway';
import { NotificationsGateway } from '../../notifications/notifications.gateway';
import { NotificationsService } from '../../notifications/notifications.service';
import { UsersService } from '../../users/users.service';
import { VisitsService } from '../../visits/visits.service';
import {
  ConciergeSession,
  SessionStatus,
} from '../entities/concierge-session.entity';
import { LiveVoiceConfig } from '../live-voice.config';
import { DigitalConciergeService } from './digital-concierge.service';
import { LiveCallRegistry } from './live-call.registry';
import { ConciergeEventRouter } from '../virtual-access/concierge-event-router';
import { VisitorGateway } from '../virtual-access/visitor.gateway';
import { LiveSessionCloser } from './live-session-closer';
import { LiveSidebandService } from './live-sideband.service';
import { RealtimeVoiceTokenService } from './realtime-voice-token.service';
import { ResidentDecisionBus } from './resident-decision.bus';
import {
  SIDEBAND_CONNECTION_FACTORY,
  type SidebandConnection,
} from './sideband-connection';

/**
 * Reproduce el problema real (prueba en dispositivo 2026-11-18): una dependencia
 * request-scoped en la cadena (`TenantContextService` -> `ToolRegistryService`,
 * `UsersService`...) vuelve implícitamente request-scoped a
 * `LiveSidebandService` y a `DigitalConciergeService`. El estado compartido y
 * las suscripciones tienen que vivir en singletons.
 */

@Injectable({ scope: Scope.REQUEST })
class FakeTenantContext {}

@Injectable({ scope: Scope.REQUEST })
class FakeToolRegistry {
  constructor(readonly tenant: FakeTenantContext) {}
  getAvailableFor(): Array<{ name: string }> {
    return [{ name: 'consultar_estado_solicitud' }];
  }
}

@Injectable({ scope: Scope.REQUEST })
class FakeUsersService {
  constructor(readonly tenant: FakeTenantContext) {}
}

interface DecisionPublisher {
  publishResidentDecision(
    session: { sessionId: string },
    approved: boolean,
    entryRegistered: boolean,
  ): void;
}

class FakeConnection implements SidebandConnection {
  isOpen = true;
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.closed = true;
  }
  onOpen(): void {
    return;
  }
  onMessage(): void {
    return;
  }
  onClose(): void {
    return;
  }
  onError(): void {
    return;
  }
  sentOfType(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((m) => m.type === type);
  }
}

const ctx: AuthorizedContext = {
  tenantId: 'org-1',
  isSuperAdmin: false,
  role: 'hub',
  channel: 'web-kiosk',
  scopes: ['digital-concierge.access'],
  requestId: 'req-1',
  sessionId: 'sess-1',
};

describe('LiveCallRegistry / ResidentDecisionBus con providers request-scoped en la cadena', () => {
  let moduleRef: TestingModule;
  let connections: FakeConnection[];
  let revokeListener: (hubId: string) => void;
  let endSessionStatus: SessionStatus;

  const attachInput = (sessionId: string, hubId: string) => ({
    conciergeSessionId: sessionId,
    liveSessionId: `live_${sessionId}`,
    hubId,
    organizationId: 'org-1',
    ctx: { ...ctx, sessionId },
    outcomeNonce: 'nonce123',
  });

  /** Una instancia por "request": contexto distinto -> instancia distinta. */
  async function sidebandFor(): Promise<LiveSidebandService> {
    return moduleRef.resolve(LiveSidebandService, ContextIdFactory.create());
  }
  async function conciergeFor(): Promise<DigitalConciergeService> {
    return moduleRef.resolve(
      DigitalConciergeService,
      ContextIdFactory.create(),
    );
  }

  function publishFrom(
    concierge: DigitalConciergeService,
    sessionId: string,
    approved: boolean,
    entryRegistered: boolean,
  ): void {
    // Mismo camino que `respondToVisitor` (método privado).
    (concierge as unknown as DecisionPublisher).publishResidentDecision(
      { sessionId },
      approved,
      entryRegistered,
    );
  }

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    connections = [];
    endSessionStatus = SessionStatus.COMPLETED;

    moduleRef = await Test.createTestingModule({
      providers: [
        FakeTenantContext,
        FakeUsersService,
        // Los mismos tokens que el módulo real.
        { provide: UsersService, useExisting: FakeUsersService },
        { provide: ToolRegistryService, useClass: FakeToolRegistry },
        { provide: ToolDispatcherService, useValue: {} },
        DigitalConciergeService,
        LiveSidebandService,
        ResidentDecisionBus,
        LiveCallRegistry,
        {
          provide: getRepositoryToken(ConciergeSession),
          useValue: {
            findOne: jest.fn(() =>
              Promise.resolve({ sessionId: 's', status: endSessionStatus }),
            ),
          },
        },
        { provide: RealtimeVoiceTokenService, useValue: {} },
        { provide: FamiliesService, useValue: {} },
        { provide: VisitsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: NotificationsGateway, useValue: {} },
        {
          provide: HubGateway,
          useValue: {
            sendVoiceEvent: jest.fn(),
            onHubRevoked: jest.fn((l: (hubId: string) => void) => {
              revokeListener = l;
              return jest.fn();
            }),
          },
        },
        {
          provide: VisitorGateway,
          useValue: { onHubRevoked: jest.fn(() => jest.fn()) },
        },
        ConciergeEventRouter,
        { provide: DoorOpenAuditor, useValue: {} },
        { provide: SmsService, useValue: {} },
        { provide: QRCodeService, useValue: {} },
        { provide: ConfigService, useValue: { get: () => undefined } },
        {
          provide: LiveVoiceConfig,
          useValue: {
            values: {
              maxCallSeconds: 360,
              hangupDelayMs: 6000,
              residentWaitSeconds: 180,
              connectDeadlineSeconds: 30,
            },
            apiBaseUrl: 'https://api.openai.test',
            apiKey: 'sk-test',
          },
        },
        { provide: LiveSessionCloser, useValue: { close: jest.fn() } },
        {
          provide: SIDEBAND_CONNECTION_FACTORY,
          useValue: () => {
            const connection = new FakeConnection();
            connections.push(connection);
            return connection;
          },
        },
      ],
    }).compile();
    // `init` ejecuta onModuleInit de los providers que Nest SÍ inicializa.
    await moduleRef.init();
  });

  afterEach(async () => {
    await moduleRef.close();
    jest.restoreAllMocks();
  });

  it('el bus y el registro son SINGLETON; el sideband y el servicio de conserjería son request-scoped (el problema de fondo)', () => {
    // `get` solo resuelve providers estáticos (singleton); en uno request-scoped lanza.
    expect(moduleRef.get(ResidentDecisionBus)).toBeInstanceOf(
      ResidentDecisionBus,
    );
    expect(moduleRef.get(LiveCallRegistry)).toBeInstanceOf(LiveCallRegistry);
    expect(() => moduleRef.get(LiveSidebandService)).toThrow(/scope/i);
    expect(() => moduleRef.get(DigitalConciergeService)).toThrow(/scope/i);
  });

  it('el registro (singleton) sí se inicializa: se suscribe a las revocaciones del hub', () => {
    expect(typeof revokeListener).toBe('function');
  });

  it('una decisión publicada desde OTRA instancia de DigitalConciergeService llega a la llamada de otra instancia de LiveSidebandService', async () => {
    const sidebandA = await sidebandFor();
    sidebandA.attach(attachInput('sess-1', 'hub-1'));

    const conciergeB = await conciergeFor();
    expect(conciergeB).not.toBe(await conciergeFor());
    publishFrom(conciergeB, 'sess-1', true, false);

    const appended = connections[0].sentOfType('session.commentary.append');
    expect(appended.length).toBeGreaterThan(0);
    // También se le informa al modelo de la delegación.
    expect(connections[0].sentOfType('response.item.create')).toHaveLength(1);
  });

  it('una decisión de otra sesión no toca la llamada', async () => {
    const sidebandA = await sidebandFor();
    sidebandA.attach(attachInput('sess-1', 'hub-1'));
    publishFrom(await conciergeFor(), 'otra', true, true);
    expect(connections[0].sentOfType('session.commentary.append')).toHaveLength(
      0,
    );
  });

  it('el 409 "una llamada por dispositivo" vale entre instancias distintas', async () => {
    const a = await sidebandFor();
    const b = await sidebandFor();
    expect(a).not.toBe(b);
    expect(a.reserveDevice('hub-1')).toBe(true);
    expect(b.reserveDevice('hub-1')).toBe(false);
    a.releaseDevice('hub-1');
    expect(b.reserveDevice('hub-1')).toBe(true);
  });

  it('hasCall y end() desde otra instancia encuentran y cierran la llamada', async () => {
    const a = await sidebandFor();
    const b = await sidebandFor();
    a.attach(attachInput('sess-1', 'hub-1'));
    expect(b.hasCall('sess-1')).toBe(true);

    await b.end('sess-1', SessionStatus.COMPLETED);
    expect(connections[0].sentOfType('session.close')).toHaveLength(1);
  });

  it('la revocación del hub (suscripción del singleton) corta la llamada creada por una instancia por-request', async () => {
    const a = await sidebandFor();
    a.attach(attachInput('sess-1', 'hub-1'));

    revokeListener('hub-1');
    expect(connections[0].sentOfType('session.close')).toHaveLength(1);
  });

  it('endForDevice desde otra instancia también la corta', async () => {
    const a = await sidebandFor();
    const b = await sidebandFor();
    a.attach(attachInput('sess-1', 'hub-1'));
    b.endForDevice('hub-1');
    expect(connections[0].sentOfType('session.close')).toHaveLength(1);
  });

  it('el apagado del módulo cierra las llamadas de instancias por-request', async () => {
    const a = await sidebandFor();
    a.attach(attachInput('sess-1', 'hub-1'));
    const registry = moduleRef.get(LiveCallRegistry);

    await registry.onModuleDestroy();

    expect(connections[0].sentOfType('session.close')).toHaveLength(1);
    expect(connections[0].closed).toBe(true);
    expect(registry.has('sess-1')).toBe(false);
  });
});
