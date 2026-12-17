import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  Logger,
  type NestInterceptor,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import request from 'supertest';
import type { App } from 'supertest/types';
import { FindOperator, type Repository } from 'typeorm';
import { AuthorizedContextFactory } from '../agent/authorized-context.factory';
import { ToolDispatcherService } from '../agent/tool-dispatcher.service';
import { ToolRegistryService } from '../agent/tool-registry.service';
import type { AuthorizedContext } from '../agent/types/authorized-context.type';
import type { AuditService } from '../audit/audit.service';
import { AuthGuard } from '../auth/auth.guard';
import { hashPassword } from '../auth/utils/auth.util';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import type { QRCodeService } from '../common/services/qrcode.service';
import type { SmsService } from '../common/services/sms.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { FamiliesService } from '../families/families.service';
import type { DoorOpenAuditor } from '../hub/door-open-auditor';
import { Hub, HubType } from '../hub/entities/hub.entity';
import { HubAuthGuard } from '../hub/guards/hub-auth.guard';
import { HubAuthFailureLimiter } from '../hub/hub-auth-failure-limiter';
import { HubCredentialCache } from '../hub/hub-credential-cache';
import type { HubGateway } from '../hub/hub.gateway';
import type { NotificationsGateway } from '../notifications/notifications.gateway';
import type { NotificationsService } from '../notifications/notifications.service';
import { User } from '../users/entities/user.entity';
import type { UsersService } from '../users/users.service';
import type { VisitsService } from '../visits/visits.service';
import { DigitalConciergeController } from './digital-concierge.controller';
import { LIVE_VOICE_EVENT } from './dto/live-voice.dto';
import {
  ConciergeSession,
  SessionStatus,
} from './entities/concierge-session.entity';
import { ConciergeAuthGuard } from './guards/concierge-auth.guard';
import { LiveVoiceConfig } from './live-voice.config';
import { LiveVoiceController } from './live-voice.controller';
import { DigitalConciergeService } from './services/digital-concierge.service';
import { LiveCallRegistry } from './services/live-call.registry';
import type { LiveSessionCloser } from './services/live-session-closer';
import { LiveSidebandService } from './services/live-sideband.service';
import { DirectCallService } from './direct-call/direct-call.service';
import { LiveVoiceSessionService } from './services/live-voice-session.service';
import type { RealtimeVoiceTokenService } from './services/realtime-voice-token.service';
import { ResidentDecisionBus } from './services/resident-decision.bus';
import type { SidebandConnection } from './services/sideband-connection';
import { VirtualCallAdmissionService } from './services/virtual-call-admission.service';
import { ConciergeEventRouter } from './virtual-access/concierge-event-router';
import { VirtualCallLimiter } from './virtual-access/virtual-call-limiter';
import {
  VIRTUAL_CALL_DAILY_CAP_PER_ORG,
  VIRTUAL_CALL_HOUSE_WINDOW_MS,
  VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB,
  VIRTUAL_CALL_MAX_PER_HOUSE,
  VIRTUAL_CALL_MAX_REJECTIONS_PER_IP,
  VIRTUAL_CALL_MAX_STARTS_PER_IP,
} from './virtual-access/virtual-call-limits';
import { VirtualHubStateCache } from './virtual-access/virtual-hub-state-cache';
import {
  VisitorGateway,
  type VisitorNamespace,
  type VisitorSocket,
} from './virtual-access/visitor.gateway';
import { VisitorSessionGuard } from './virtual-access/visitor-session.guard';
import { VisitorSessionFailureLimiter } from './virtual-access/visitor-session-failure-limiter';
import { VisitorSessionTokens } from './virtual-access/visitor-session-tokens';

const SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n';

class FakeConnection implements SidebandConnection {
  isOpen = false;
  readonly sent: Array<Record<string, unknown>> = [];
  private openListener: () => void = () => undefined;
  private messageListener: (raw: string) => void = () => undefined;
  private closeListener: () => void = () => undefined;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.isOpen = false;
  }
  onOpen(listener: () => void): void {
    this.openListener = listener;
  }
  onMessage(listener: (raw: string) => void): void {
    this.messageListener = listener;
  }
  onClose(listener: () => void): void {
    this.closeListener = listener;
  }
  onError(): void {
    // Not exercised here.
  }
  open(): void {
    this.isOpen = true;
    this.openListener();
  }
  receive(event: Record<string, unknown>): void {
    this.messageListener(JSON.stringify(event));
  }
  /** The sideband socket dropped without `session.closed`. */
  drop(): void {
    this.isOpen = false;
    this.closeListener();
  }
  closeRequests(): number {
    return this.sent.filter((message) => message.type === 'session.close')
      .length;
  }
}

/** `concierge_sessions` in memory: enough of the repository for these flows. */
class FakeSessionRepository {
  rows: ConciergeSession[] = [];
  private sequence = 0;
  failNextSave = false;

  create(row: Partial<ConciergeSession>): ConciergeSession {
    return { ...row } as ConciergeSession;
  }

  save(row: ConciergeSession): Promise<ConciergeSession> {
    if (this.failNextSave) {
      this.failNextSave = false;
      return Promise.reject(new Error('BD caída'));
    }
    if (!row.id) {
      this.sequence += 1;
      row.id = `row-${this.sequence}`;
      row.createdAt = row.createdAt ?? new Date();
      this.rows.push(row);
    }
    return Promise.resolve(row);
  }

  findOne(options: {
    where: { sessionId: string };
  }): Promise<ConciergeSession | null> {
    const row = this.rows.find((r) => r.sessionId === options.where.sessionId);
    return Promise.resolve(row ? { ...row } : null);
  }

  update(
    criteria: Record<string, unknown>,
    patch: Partial<ConciergeSession>,
  ): Promise<{ affected: number }> {
    const matched = this.rows.filter((row) => matches(row, criteria));
    for (const row of matched) {
      Object.assign(row, patch);
    }
    return Promise.resolve({ affected: matched.length });
  }

  count(options: { where: Record<string, unknown> }): Promise<number> {
    return Promise.resolve(
      this.rows.filter((row) => matches(row, options.where)).length,
    );
  }

  /** A past virtual call of the condominium, for the database caps. */
  seedVirtualCall(
    organizationId: string,
    overrides: Partial<ConciergeSession> = {},
  ): void {
    this.sequence += 1;
    this.rows.push({
      id: `seed-${this.sequence}`,
      sessionId: `seed-session-${this.sequence}`,
      organizationId,
      source: 'virtual-kiosk',
      status: SessionStatus.COMPLETED,
      createdAt: new Date(),
      // A past call whose voice was established (the only ones that count).
      voiceEstablishedAt: new Date(),
      ...overrides,
    } as ConciergeSession);
  }
}

function matches(
  row: ConciergeSession,
  where: Record<string, unknown>,
): boolean {
  const record = row as unknown as Record<string, unknown>;
  return Object.entries(where).every(([key, expected]) => {
    const actual = record[key];
    if (expected instanceof FindOperator) {
      const value: unknown = expected.value;
      if (expected.type === 'moreThanOrEqual') {
        return actual instanceof Date && value instanceof Date
          ? actual.getTime() >= value.getTime()
          : false;
      }
      if (expected.type === 'not') {
        // `Not(IsNull())`
        if (value instanceof FindOperator) {
          return actual !== null && actual !== undefined;
        }
        return actual !== value;
      }
      throw new Error(`operador no soportado en la prueba: ${expected.type}`);
    }
    return actual === expected;
  });
}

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

/**
 * Voice calls from a visitor's phone, end to end over HTTP with the REAL
 * guards (`ConciergeAuthGuard`, `VisitorSessionGuard`, `HubAuthGuard`), the real
 * throttlers, the real `LiveCallRegistry` / `LiveSidebandService` (fake OpenAI
 * socket), the real `VisitorGateway` and the real admission service on an
 * in-memory session table. Nothing here talks to OpenAI.
 */
describe('Llamadas de voz desde el kiosco virtual (HTTP)', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
  const VK = `vk-${ORG}`;
  const OTHER_VK = `vk-${OTHER_ORG}`;
  const ACCESS = 'AbCdEfGhIjKlMnOpQrStUv';
  const OTHER_ACCESS = 'ZyXwVuTsRqPoNmLkJiHgFe';
  const HUB_SECRET = 'secret-del-kiosko';
  const VOICE = '/api/v1/concierge/voice/sessions';

  const tokens = new VisitorSessionTokens(
    new ConfigService({ BETTER_AUTH_SECRET: 'x'.repeat(48) }),
  );

  let app: INestApplication<App>;
  let secretHash: string;
  let hubs: Record<string, Hub>;
  let sessions: FakeSessionRepository;
  let registry: LiveCallRegistry;
  let visitorGateway: VisitorGateway;
  let stateCache: VirtualHubStateCache;
  let sessionFailures: VisitorSessionFailureLimiter;
  let hubGateway: {
    sendVoiceEvent: jest.Mock;
    sendVisitorResponse: jest.Mock;
    sendDoorOpen: jest.Mock;
    onHubRevoked: jest.Mock;
  };
  let connections: FakeConnection[];
  let failNextConnection: boolean;
  let liveStart: jest.Mock;
  let closerClose: jest.Mock;
  let auditLog: jest.Mock;
  let notify: jest.Mock;
  let toolDispatcher: { resolve: jest.Mock; execute: jest.Mock };
  let liveConfig: { values: Record<string, number> };
  let callLimiter: VirtualCallLimiter;
  let hubLimiter: HubAuthFailureLimiter;
  let socketMiddleware: (
    socket: VisitorSocket,
    next: (error?: Error) => void,
  ) => void;
  let logSpies: jest.SpyInstance[];
  let ipSequence: number;

  class FakeTenantInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler) {
      const req = context
        .switchToHttp()
        .getRequest<{ tenantContext?: TenantContext }>();
      req.tenantContext ??= { organizationId: null, isSuperAdmin: false };
      return next.handle();
    }
  }

  interface Visitor {
    token: string;
    visitorId: string;
    headers: Record<string, string>;
  }

  function visitor(
    hubId = VK,
    organizationId = ORG,
    accessToken = ACCESS,
  ): Visitor {
    const issued = tokens.issue({ hubId, organizationId, accessToken });
    return {
      token: issued.token,
      visitorId: issued.visitorId,
      headers: { 'X-Visitor-Token': issued.token },
    };
  }

  function asKiosk(hubId = 'kiosk-1'): Record<string, string> {
    return { 'X-Hub-Id': hubId, 'X-Hub-Secret': HUB_SECRET };
  }

  /** A client IP nobody else used in this test (the start limit is per IP). */
  function freshIp(): string {
    ipSequence += 1;
    return `10.77.${(ipSequence >> 8) & 255}.${ipSequence & 255}`;
  }

  function startCall(
    headers: Record<string, string>,
    houseNumber = '15',
    ip: string = freshIp(),
  ) {
    return request(app.getHttpServer())
      .post(VOICE)
      .set(headers)
      .set('X-Forwarded-For', ip)
      .send({ houseNumber, sdpOffer: SDP });
  }

  function endCall(headers: Record<string, string>, sessionId: string) {
    return request(app.getHttpServer())
      .post(`${VOICE}/${sessionId}/end`)
      .set(headers)
      .set('X-Forwarded-For', freshIp())
      .send({});
  }

  function status(headers: Record<string, string>, sessionId: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/concierge/session/${sessionId}/status`)
      .set(headers)
      .set('X-Forwarded-For', freshIp());
  }

  async function startedSessionId(
    headers: Record<string, string>,
    houseNumber = '15',
  ): Promise<string> {
    const response = await startCall(headers, houseNumber).expect(201);
    return (response.body as { sessionId: string }).sessionId;
  }

  function lastConnection(): FakeConnection {
    return connections[connections.length - 1];
  }

  /** Lets the fire-and-forget closing chain (`finishSession`) settle. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** OpenAI confirms the end of the call on its sideband socket. */
  async function upstreamClosed(connection: FakeConnection): Promise<void> {
    connection.receive({ type: 'session.closed', reason: 'close_requested' });
    await settle();
  }

  function expectNoSlotsTaken(): void {
    expect(registry.reservedSlots).toBe(0);
    expect(registry.size).toBe(0);
    expect(registry.visitorCallCount(VK)).toBe(0);
  }

  function rowOf(sessionId: string): ConciergeSession {
    const row = sessions.rows.find((r) => r.sessionId === sessionId);
    if (!row) {
      throw new Error(`sesión ${sessionId} no encontrada`);
    }
    return row;
  }

  async function connectSocket(token: string): Promise<FakeSocket> {
    const socket: FakeSocket = {
      id: `sock-${freshIp()}`,
      handshake: {
        auth: { visitorToken: token },
        address: freshIp(),
        headers: {},
      },
      data: {},
      disconnected: false,
      emit: jest.fn(),
      disconnect: jest.fn(() => {
        socket.disconnected = true;
        visitorGateway.handleDisconnect(socket as unknown as VisitorSocket);
      }),
    };
    const error = await new Promise<Error | undefined>((resolve) => {
      socketMiddleware(socket as unknown as VisitorSocket, resolve);
    });
    if (error) {
      throw error;
    }
    visitorGateway.handleConnection(socket as unknown as VisitorSocket);
    return socket;
  }

  function voiceEvents(socket: FakeSocket): Array<Record<string, unknown>> {
    return (socket.emit.mock.calls as Array<[string, Record<string, unknown>]>)
      .filter(([event]) => event === LIVE_VOICE_EVENT)
      .map(([, payload]) => payload);
  }

  beforeAll(async () => {
    secretHash = await hashPassword(HUB_SECRET);
  });

  beforeEach(async () => {
    logSpies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(),
    );
    ipSequence = 0;
    hubs = {
      'kiosk-1': {
        hubId: 'kiosk-1',
        type: HubType.WEB_KIOSK,
        organizationId: ORG,
        secretHash,
        active: true,
      } as Hub,
      [VK]: {
        hubId: VK,
        type: HubType.VIRTUAL_KIOSK,
        organizationId: ORG,
        secretHash: null,
        publicAccessToken: ACCESS,
        active: true,
      } as Hub,
      [OTHER_VK]: {
        hubId: OTHER_VK,
        type: HubType.VIRTUAL_KIOSK,
        organizationId: OTHER_ORG,
        secretHash: null,
        publicAccessToken: OTHER_ACCESS,
        active: true,
      } as Hub,
    };
    const hubRepository = {
      findOne: jest.fn(
        ({ where }: { where: { hubId: string; active?: boolean } }) => {
          const hub = hubs[where.hubId];
          if (!hub || (where.active === true && !hub.active)) {
            return Promise.resolve(null);
          }
          return Promise.resolve(hub);
        },
      ),
    };

    sessions = new FakeSessionRepository();
    connections = [];
    failNextConnection = false;
    hubGateway = {
      sendVoiceEvent: jest.fn().mockReturnValue(true),
      sendVisitorResponse: jest.fn().mockReturnValue(true),
      sendDoorOpen: jest.fn().mockReturnValue(1),
      onHubRevoked: jest.fn(() => jest.fn()),
    };
    stateCache = new VirtualHubStateCache();
    sessionFailures = new VisitorSessionFailureLimiter();
    hubLimiter = new HubAuthFailureLimiter(
      new ConfigService({ TRUST_PROXY: '1' }),
    );
    const visitorGuard = new VisitorSessionGuard(
      hubRepository as unknown as Repository<Hub>,
      tokens,
      stateCache,
      // The gateway only uses `authenticate`, which never reads route metadata.
      { get: () => undefined } as never,
      sessionFailures,
    );
    visitorGateway = new VisitorGateway(visitorGuard, hubLimiter);
    visitorGateway.afterInit({
      use: (fn: typeof socketMiddleware) => {
        socketMiddleware = fn;
      },
    } as unknown as VisitorNamespace);

    const router = new ConciergeEventRouter(
      hubGateway as unknown as HubGateway,
      visitorGateway,
    );
    const bus = new ResidentDecisionBus();
    registry = new LiveCallRegistry(
      bus,
      hubGateway as unknown as HubGateway,
      visitorGateway,
    );
    registry.onModuleInit();

    notify = jest.fn().mockResolvedValue([]);
    const conciergeService = new DigitalConciergeService(
      sessions as unknown as Repository<ConciergeSession>,
      {} as RealtimeVoiceTokenService,
      {} as UsersService,
      {} as FamiliesService,
      { expireRequest: jest.fn() } as unknown as VisitsService,
      { notify, resolveByRef: jest.fn() } as unknown as NotificationsService,
      {} as NotificationsGateway,
      hubGateway as unknown as HubGateway,
      { record: jest.fn() } as unknown as DoorOpenAuditor,
      { isEnabled: () => false } as unknown as SmsService,
      {} as QRCodeService,
      { get: () => undefined } as unknown as ConfigService,
      bus,
      router,
    );

    liveConfig = {
      values: {
        maxCallSeconds: 360,
        hangupDelayMs: 6_000,
        residentWaitSeconds: 180,
        connectDeadlineSeconds: 30,
        postOutcomeIdleSeconds: 30,
        postOutcomeMaxSeconds: 120,
        delegationStallSeconds: 6,
      },
    };
    const config = {
      ...liveConfig,
      apiBaseUrl: 'https://api.openai.test',
      apiKey: 'sk-test',
    } as unknown as LiveVoiceConfig;
    closerClose = jest.fn().mockResolvedValue(undefined);
    toolDispatcher = { resolve: jest.fn(), execute: jest.fn() };
    const toolRegistry = { getAvailableFor: jest.fn(() => []) };
    const sideband = new LiveSidebandService(
      config,
      toolDispatcher as unknown as ToolDispatcherService,
      toolRegistry as unknown as ToolRegistryService,
      conciergeService,
      router,
      () => {
        if (failNextConnection) {
          failNextConnection = false;
          throw new Error('no se pudo abrir el socket');
        }
        const connection = new FakeConnection();
        connections.push(connection);
        return connection;
      },
      { close: closerClose } as unknown as LiveSessionCloser,
      registry,
    );

    let liveSequence = 0;
    liveStart = jest.fn(() => {
      liveSequence += 1;
      return Promise.resolve({
        liveSessionId: `live_u2_${liveSequence}`,
        sdpAnswer: 'ANSWER',
        outcomeNonce: 'a1b2c3d4',
      });
    });

    const family = (id: string, identifier: string, members: number) => ({
      status: 'found',
      family: {
        id,
        unit: { identifier },
        members: Array.from({ length: members }, (_, i) => ({
          id: `${id}-resident-${i}`,
        })),
      },
    });
    const houses: Record<string, unknown> = {
      '15': family('family-15', 'A-15', 2),
      '20': family('family-20', 'A-20', 1),
      '50': family('family-50', 'A-50', 0),
      '303': { status: 'ambiguous', options: ['A-303', 'B-303'] },
      'A-303': family('family-a303', 'A-303', 1),
      'B-303': family('family-b303', 'B-303', 1),
    };
    const familiesService = {
      resolveHouse: jest.fn((house: string) =>
        Promise.resolve(houses[house] ?? { status: 'not-found' }),
      ),
    };
    auditLog = jest.fn().mockResolvedValue({});
    callLimiter = new VirtualCallLimiter();
    const admission = new VirtualCallAdmissionService(
      conciergeService,
      familiesService as unknown as FamiliesService,
      callLimiter,
      { notify } as unknown as NotificationsService,
      { log: auditLog } as unknown as AuditService,
    );

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [LiveVoiceController, DigitalConciergeController],
      providers: [
        AuthGuard,
        HubAuthGuard,
        { provide: HubAuthFailureLimiter, useValue: hubLimiter },
        HubCredentialCache,
        ConciergeAuthGuard,
        VisitorSessionGuard,
        { provide: VisitorSessionFailureLimiter, useValue: sessionFailures },
        { provide: VirtualHubStateCache, useValue: stateCache },
        { provide: VisitorSessionTokens, useValue: tokens },
        AuthorizedContextFactory,
        { provide: DigitalConciergeService, useValue: conciergeService },
        { provide: LiveSidebandService, useValue: sideband },
        {
          // Direct call: not exercised here (no voice call is live).
          provide: DirectCallService,
          useValue: {
            canTalk: () => false,
            hasDirectCall: () => false,
            abandon: jest.fn(),
          },
        },
        {
          provide: LiveVoiceSessionService,
          useValue: { start: liveStart },
        },
        { provide: LiveVoiceConfig, useValue: config },
        { provide: VirtualCallAdmissionService, useValue: admission },
        { provide: ToolDispatcherService, useValue: toolDispatcher },
        { provide: ToolRegistryService, useValue: toolRegistry },
        {
          provide: getRepositoryToken(User),
          useValue: { findOne: jest.fn().mockResolvedValue(null) },
        },
        { provide: getRepositoryToken(Hub), useValue: hubRepository },
        {
          provide: BetterAuthService,
          useValue: { api: { getSession: jest.fn().mockResolvedValue(null) } },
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
    // One proxy in front (as in production): `req.ip` is the forwarded address.
    (
      app.getHttpAdapter().getInstance() as {
        set: (key: string, value: unknown) => void;
      }
    ).set('trust proxy', true);
    await app.init();
  });

  afterEach(async () => {
    await registry.onModuleDestroy();
    visitorGateway.onModuleDestroy();
    callLimiter.onModuleDestroy();
    sessionFailures.onModuleDestroy();
    hubLimiter.onModuleDestroy();
    await app?.close();
    jest.restoreAllMocks();
  });

  describe('crear la llamada', () => {
    it('visitante: 201 con el contrato del kiosko y la sesión queda a SU nombre', async () => {
      const caller = visitor();

      const response = await startCall(caller.headers, '15').expect(201);

      expect(response.body).toEqual({
        sessionId: expect.any(String) as string,
        sdpAnswer: 'ANSWER',
        maxCallSeconds: 360,
      });
      const row = rowOf((response.body as { sessionId: string }).sessionId);
      expect(row).toMatchObject({
        hubId: VK,
        organizationId: ORG,
        source: 'virtual-kiosk',
        visitorId: caller.visitorId,
        targetFamilyId: 'family-15',
        destinationHouse: 'A-15',
        status: SessionStatus.ACTIVE,
      });
      expect(registry.has(row.sessionId)).toBe(true);
      expect(registry.visitorCallCount(VK)).toBe(1);
    });

    it('la voz se crea con el canal virtual-kiosk (derivado de la credencial, nunca del body)', async () => {
      await startCall(visitor().headers).expect(201);

      const [{ ctx, houseNumber }] = liveStart.mock.calls[0] as [
        { ctx: AuthorizedContext; houseNumber: string },
      ];
      expect(ctx).toMatchObject({
        channel: 'virtual-kiosk',
        tenantId: ORG,
        role: 'hub',
        scopes: ['digital-concierge.access'],
      });
      expect(ctx.sessionId).toEqual(expect.any(String));
      expect(houseNumber).toBe('15');
    });

    it('el body no puede elegir canal, visitante ni condominio (400)', async () => {
      const caller = visitor();
      for (const extra of [
        { channel: 'human' },
        { visitorId: 'AAAAAAAAAAAAAAAAAAAAAA' },
        { organizationId: OTHER_ORG },
      ]) {
        await request(app.getHttpServer())
          .post(VOICE)
          .set(caller.headers)
          .set('X-Forwarded-For', freshIp())
          .send({ houseNumber: '15', sdpOffer: SDP, ...extra })
          .expect(400);
      }
      expect(sessions.rows).toHaveLength(0);
      expectNoSlotsTaken();
    });

    it('sin sesión de visitante ni credencial -> 401; token inválido -> 401', async () => {
      await startCall({}).expect(401);
      await startCall({ 'X-Visitor-Token': 'basura' }).expect(401);
      expect(sessions.rows).toHaveLength(0);
    });

    it('el kiosko fijo sigue creando su llamada como antes (source hub, sin visitorId)', async () => {
      const response = await startCall(asKiosk()).expect(201);

      const row = rowOf((response.body as { sessionId: string }).sessionId);
      expect(row).toMatchObject({
        hubId: 'kiosk-1',
        source: 'hub',
        visitorId: null,
        targetFamilyId: null,
      });
      expect(
        (liveStart.mock.calls[0] as [{ ctx: AuthorizedContext }])[0].ctx
          .channel,
      ).toBe('web-kiosk');
      expect(auditLog).not.toHaveBeenCalled();
      expect(registry.visitorCallCount(VK)).toBe(0);
    });
  });

  describe('el resto del conserje sigue cerrado para el visitante (403)', () => {
    it.each([
      ['POST', '/api/v1/concierge/session/start'],
      ['POST', '/api/v1/concierge/agent-config/15'],
      ['POST', '/api/v1/concierge/context/15'],
      ['POST', '/api/v1/concierge/session/cualquiera/execute-tool'],
      ['POST', '/api/v1/concierge/session/cualquiera/end'],
    ])('%s %s -> 403 sin efectos', async (_method, url) => {
      await request(app.getHttpServer())
        .post(url)
        .set(visitor().headers)
        .send({ toolName: 'abrir_acceso', parameters: { tipo: 'puerta' } })
        .expect(403);

      expect(toolDispatcher.execute).not.toHaveBeenCalled();
      expect(sessions.rows).toHaveLength(0);
    });

    it('ni siquiera sobre SU propia llamada puede usar execute-tool ni el /end legacy', async () => {
      const caller = visitor();
      const sessionId = await startedSessionId(caller.headers);

      await request(app.getHttpServer())
        .post(`/api/v1/concierge/session/${sessionId}/execute-tool`)
        .set(caller.headers)
        .send({ toolName: 'abrir_acceso', parameters: { tipo: 'puerta' } })
        .expect(403);
      await request(app.getHttpServer())
        .post(`/api/v1/concierge/session/${sessionId}/end`)
        .set(caller.headers)
        .send({})
        .expect(403);

      expect(toolDispatcher.execute).not.toHaveBeenCalled();
      expect(rowOf(sessionId).status).toBe(SessionStatus.ACTIVE);
    });
  });

  describe('una llamada por celular y cupo por condominio', () => {
    it('el mismo celular no abre dos llamadas: 409 call_already_active', async () => {
      const caller = visitor();
      await startCall(caller.headers).expect(201);

      const second = await startCall(caller.headers).expect(409);

      expect(second.body).toEqual({
        statusCode: 409,
        code: 'call_already_active',
        message: 'Ya tienes una llamada en curso desde este teléfono.',
      });
      expect(sessions.rows).toHaveLength(1);
      expect(registry.visitorCallCount(VK)).toBe(1);
    });

    it(`${VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB} visitantes llaman a la vez; el siguiente recibe "línea ocupada" con code line_busy`, async () => {
      for (let i = 0; i < VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB; i++) {
        await startCall(visitor().headers, i === 0 ? '15' : '20').expect(201);
      }

      const busy = await startCall(visitor().headers, '20').expect(409);

      expect(busy.body).toEqual({
        statusCode: 409,
        code: 'line_busy',
        message: 'La línea está ocupada, intenta en un momento.',
      });
      expect(sessions.rows).toHaveLength(VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB);
      expect(liveStart).toHaveBeenCalledTimes(
        VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB,
      );
    });

    it('al terminar una llamada se libera su cupo: el siguiente visitante entra', async () => {
      const first = visitor();
      const firstSession = await startedSessionId(first.headers, '15');
      const firstConnection = lastConnection();
      await startCall(visitor().headers, '20').expect(201);
      await startCall(visitor().headers, '20').expect(409);

      firstConnection.open();
      await endCall(first.headers, firstSession).expect(204);
      await upstreamClosed(firstConnection);

      await startCall(visitor().headers, '20').expect(201);
      expect(registry.visitorCallCount(VK)).toBe(
        VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB,
      );
    });

    it('la línea de un condominio no ocupa la de otro, ni la del kiosko fijo', async () => {
      for (let i = 0; i < VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB; i++) {
        await startCall(visitor().headers, i === 0 ? '15' : '20').expect(201);
      }

      await startCall(
        visitor(OTHER_VK, OTHER_ORG, OTHER_ACCESS).headers,
      ).expect(201);
      await startCall(asKiosk()).expect(201);
    });
  });

  describe('aislamiento: cada quien solo ve y termina SU llamada', () => {
    it('el dueño consulta el estado y termina su llamada', async () => {
      const owner = visitor();
      const sessionId = await startedSessionId(owner.headers);
      lastConnection().open();

      const state = await status(owner.headers, sessionId).expect(201);
      expect(state.body).toEqual(expect.objectContaining({ active: true }));

      await endCall(owner.headers, sessionId).expect(204);
      expect(lastConnection().closeRequests()).toBe(1);
    });

    it('otro visitante del MISMO condominio -> 403 en status y en end; la llamada sigue viva', async () => {
      const owner = visitor();
      const intruder = visitor();
      const sessionId = await startedSessionId(owner.headers);
      const connection = lastConnection();
      connection.open();

      await status(intruder.headers, sessionId).expect(403);
      await endCall(intruder.headers, sessionId).expect(403);

      expect(connection.closeRequests()).toBe(0);
      expect(registry.has(sessionId)).toBe(true);
      expect(rowOf(sessionId).status).toBe(SessionStatus.ACTIVE);
    });

    it('un visitante de OTRO condominio -> 403', async () => {
      const sessionId = await startedSessionId(visitor().headers);
      const outsider = visitor(OTHER_VK, OTHER_ORG, OTHER_ACCESS);

      await status(outsider.headers, sessionId).expect(403);
      await endCall(outsider.headers, sessionId).expect(403);
      expect(registry.has(sessionId)).toBe(true);
    });

    it('el kiosko fijo del condominio no ve ni termina la llamada de un visitante', async () => {
      const sessionId = await startedSessionId(visitor().headers);
      const connection = lastConnection();
      connection.open();

      await status(asKiosk(), sessionId).expect(403);
      await endCall(asKiosk(), sessionId).expect(403);

      expect(connection.closeRequests()).toBe(0);
    });

    it('un visitante no ve ni termina la llamada del kiosko fijo', async () => {
      const kioskSession = await startedSessionId(asKiosk());
      const connection = lastConnection();
      connection.open();
      const caller = visitor();

      await status(caller.headers, kioskSession).expect(403);
      await endCall(caller.headers, kioskSession).expect(403);

      expect(connection.closeRequests()).toBe(0);
      expect(registry.has(kioskSession)).toBe(true);
    });

    it('la sesión renovada (mismo visitorId, token nuevo) sigue siendo dueña', async () => {
      const owner = visitor();
      const sessionId = await startedSessionId(owner.headers);
      lastConnection().open();
      const renewed = tokens.issue({
        hubId: VK,
        organizationId: ORG,
        accessToken: ACCESS,
        visitorId: owner.visitorId,
      });

      await status({ 'X-Visitor-Token': renewed.token }, sessionId).expect(201);
      await endCall({ 'X-Visitor-Token': renewed.token }, sessionId).expect(
        204,
      );
    });
  });

  describe('límites por IP: llamadas creadas y intentos rechazados se cuentan aparte', () => {
    const TOO_MANY = {
      statusCode: 429,
      code: 'too_many_calls',
      message:
        'Demasiadas llamadas desde esta conexión. Intenta en unos minutos.',
    };

    /**
     * Rejected attempts already counted for `ip`, loaded straight into the
     * limiter: over HTTP the route's burst limit (6 per minute and IP) would
     * answer first.
     */
    function previousRejections(ip: string, count: number): void {
      for (let i = 0; i < count; i++) {
        callLimiter.recordIpRejection(ip);
      }
    }

    /** A full call from `ip`: created, hung up and confirmed closed. */
    async function completedCall(ip: string, house = '15'): Promise<void> {
      const caller = visitor();
      const response = await startCall(caller.headers, house, ip).expect(201);
      const connection = lastConnection();
      connection.open();
      await endCall(
        caller.headers,
        (response.body as { sessionId: string }).sessionId,
      ).expect(204);
      await upstreamClosed(connection);
    }

    it(`${VIRTUAL_CALL_MAX_STARTS_PER_IP} llamadas creadas desde una IP; la siguiente -> 429 too_many_calls, aunque cambie de sesión de visitante`, async () => {
      const ip = '203.0.113.50';
      await completedCall(ip, '15');
      await completedCall(ip, '20');
      await completedCall(ip, '15');
      const created = sessions.rows.length;

      const next = await startCall(visitor().headers, '20', ip);

      expect(created).toBe(VIRTUAL_CALL_MAX_STARTS_PER_IP);
      expect(next.status).toBe(429);
      expect(next.body).toEqual(TOO_MANY);
      expect(sessions.rows).toHaveLength(created);
      expectNoSlotsTaken();
    });

    it('una casa mal marcada NO gasta el cupo de llamadas: tras varios rechazos el visitante igual puede llamar', async () => {
      const ip = '203.0.113.51';
      previousRejections(ip, VIRTUAL_CALL_MAX_REJECTIONS_PER_IP - 3);
      await startCall(visitor().headers, '99', ip).expect(409);
      await startCall(visitor().headers, '50', ip).expect(409);

      for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP; i++) {
        await completedCall(ip, i === 0 ? '15' : '20');
      }
    });

    it(`${VIRTUAL_CALL_MAX_REJECTIONS_PER_IP} intentos rechazados desde una IP; el siguiente -> too_many_calls sin mirar la casa (no sirve para enumerar)`, async () => {
      const ip = '203.0.113.52';
      previousRejections(ip, VIRTUAL_CALL_MAX_REJECTIONS_PER_IP - 2);
      await startCall(visitor().headers, '99', ip).expect(409);
      await startCall(visitor().headers, '99', ip).expect(409);

      const unknownHouse = await startCall(visitor().headers, '99', ip);
      const realHouse = await startCall(visitor().headers, '15', ip);

      expect(unknownHouse.status).toBe(429);
      expect(unknownHouse.body).toEqual(TOO_MANY);
      // Same answer whether the house exists or not: nothing to learn.
      expect(realHouse.status).toBe(unknownHouse.status);
      expect(realHouse.body).toEqual(unknownHouse.body);
      expect(sessions.rows).toHaveLength(0);
      expect(liveStart).not.toHaveBeenCalled();
      expectNoSlotsTaken();
    });

    it('insistir estando bloqueado: no alarga el bloqueo y deja UNA sola fila de auditoría', async () => {
      const ip = '203.0.113.53';
      previousRejections(ip, VIRTUAL_CALL_MAX_REJECTIONS_PER_IP);
      const record = jest.spyOn(callLimiter, 'recordIpRejection');

      for (let i = 0; i < 4; i++) {
        await startCall(visitor().headers, '15', ip).expect(429);
      }

      expect(record).not.toHaveBeenCalled();
      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(
        (auditLog.mock.calls as Array<[{ newValue: { reason: string } }]>)[0][0]
          .newValue.reason,
      ).toBe('too_many_calls');
    });

    it('otra IP tiene sus propios contadores y el kiosko fijo no los comparte', async () => {
      const ip = '203.0.113.54';
      previousRejections(ip, VIRTUAL_CALL_MAX_REJECTIONS_PER_IP);
      await startCall(visitor().headers, '15', ip).expect(429);

      await startCall(visitor().headers, '15', '203.0.113.55').expect(201);
      await startCall(asKiosk(), '15', ip).expect(201);
    });

    it('IPv6: cuenta por /64 (rotar la dirección dentro del prefijo no ayuda)', async () => {
      previousRejections('2001:db8:1:1::1', VIRTUAL_CALL_MAX_REJECTIONS_PER_IP);

      await startCall(visitor().headers, '15', '2001:db8:1:1::ffff').expect(
        429,
      );
      await startCall(visitor().headers, '15', '2001:db8:1:2::1').expect(201);
    });

    it('una llamada admitida que falla en OpenAI también gastó un inicio (el intento fue real)', async () => {
      const ip = '203.0.113.56';
      for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP; i++) {
        liveStart.mockRejectedValueOnce(new Error('upstream'));
        await startCall(visitor().headers, '15', ip).expect(500);
      }

      await startCall(visitor().headers, '15', ip).expect(429);
      expectNoSlotsTaken();
    });

    it('ráfaga (6 por minuto e IP, cualquier resultado): el visitante ve el MISMO 429 too_many_calls', async () => {
      const ip = '203.0.113.57';
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        statuses.push((await startCall(visitor().headers, '99', ip)).status);
      }

      const burst = await startCall(visitor().headers, '99', ip);

      expect(statuses).toEqual([409, 409, 409, 409, 409, 409]);
      expect(burst.status).toBe(429);
      expect(burst.body).toEqual(TOO_MANY);
    });

    it('ráfaga en IPv6: el contador del throttler también es por /64', async () => {
      for (let i = 1; i <= 6; i++) {
        await startCall(visitor().headers, '99', `2001:db8:7:7::${i}`);
      }

      const burst = await startCall(
        visitor().headers,
        '99',
        '2001:db8:7:7:abcd::1',
      );

      expect(burst.status).toBe(429);
      expect(burst.body).toEqual(TOO_MANY);
    });

    it('la ráfaga del kiosko fijo conserva su 429 de siempre (sin code)', async () => {
      let last = await startCall(asKiosk(), '15', '203.0.113.58');
      for (let i = 0; i < 6; i++) {
        last = await startCall(asKiosk(), '15', '203.0.113.58');
      }

      expect(last.status).toBe(429);
      expect(last.body).not.toHaveProperty('code');
    });
  });

  describe('tope diario por condominio (en la base)', () => {
    it(`con ${VIRTUAL_CALL_DAILY_CAP_PER_ORG} llamadas hoy -> 429 daily_limit_reached y UNA alerta a portería`, async () => {
      for (let i = 0; i < VIRTUAL_CALL_DAILY_CAP_PER_ORG; i++) {
        sessions.seedVirtualCall(ORG);
      }

      const first = await startCall(visitor().headers).expect(429);
      await startCall(visitor().headers).expect(429);

      expect(first.body).toEqual({
        statusCode: 429,
        code: 'daily_limit_reached',
        message:
          'Por hoy no es posible llamar desde este acceso; pide ayuda en portería.',
      });
      expect(liveStart).not.toHaveBeenCalled();
      expect(notify).toHaveBeenCalledTimes(1);
      expect((notify.mock.calls as unknown[][])[0][0]).toMatchObject({
        eventKey: 'kiosk.codes-blocked',
        recipients: { organizationId: ORG },
      });
      expect(sessions.rows).toHaveLength(VIRTUAL_CALL_DAILY_CAP_PER_ORG);
      expectNoSlotsTaken();
    });

    it(`${VIRTUAL_CALL_DAILY_CAP_PER_ORG} peticiones que fallan ANTES de establecer la voz (OpenAI caído) no agotan el tope diario ni el de la casa`, async () => {
      liveStart.mockRejectedValue(new Error('upstream'));
      for (let i = 0; i < VIRTUAL_CALL_DAILY_CAP_PER_ORG; i++) {
        await startCall(visitor().headers, '15').expect(500);
      }
      expect(sessions.rows).toHaveLength(VIRTUAL_CALL_DAILY_CAP_PER_ORG);
      expect(
        sessions.rows.every(
          (row) =>
            row.status === SessionStatus.CANCELLED && !row.voiceEstablishedAt,
        ),
      ).toBe(true);
      liveStart.mockImplementation(() =>
        Promise.resolve({
          liveSessionId: 'live_u2_ok',
          sdpAnswer: 'ANSWER',
          outcomeNonce: 'a1b2c3d4',
        }),
      );

      // Neither `daily_limit_reached` nor `house_unavailable` for house 15.
      const response = await startCall(visitor().headers, '15').expect(201);

      expect(
        rowOf((response.body as { sessionId: string }).sessionId)
          .voiceEstablishedAt,
      ).toBeInstanceOf(Date);
      expect(notify).not.toHaveBeenCalled();
    });

    it('un offer que el proveedor rechaza (400) tampoco cuenta', async () => {
      liveStart.mockRejectedValue(
        new BadRequestException(
          'La oferta de audio del navegador no es válida',
        ),
      );
      for (let i = 0; i < VIRTUAL_CALL_MAX_PER_HOUSE + 2; i++) {
        await startCall(visitor().headers, '15').expect(400);
      }
      liveStart.mockResolvedValue({
        liveSessionId: 'live_u2_ok',
        sdpAnswer: 'ANSWER',
        outcomeNonce: 'a1b2c3d4',
      });

      await startCall(visitor().headers, '15').expect(201);
    });

    it('las llamadas de ayer, las de otro condominio y las del kiosko fijo no cuentan', async () => {
      const yesterday = new Date(Date.now() - 26 * 60 * 60_000);
      for (let i = 0; i < VIRTUAL_CALL_DAILY_CAP_PER_ORG; i++) {
        sessions.seedVirtualCall(ORG, { createdAt: yesterday });
        sessions.seedVirtualCall(OTHER_ORG);
        sessions.seedVirtualCall(ORG, { source: 'hub' });
      }

      await startCall(visitor().headers).expect(201);
    });

    it('el tope no afecta al kiosko fijo', async () => {
      for (let i = 0; i < VIRTUAL_CALL_DAILY_CAP_PER_ORG; i++) {
        sessions.seedVirtualCall(ORG);
      }

      await startCall(asKiosk()).expect(201);
    });
  });

  describe('protección del residente y sin oráculo de casas', () => {
    function recent(minutesAgo: number): Date {
      return new Date(Date.now() - minutesAgo * 60_000);
    }

    it('casa inexistente, sin residentes y bloqueada por su tope: la MISMA respuesta', async () => {
      for (let i = 0; i < VIRTUAL_CALL_MAX_PER_HOUSE; i++) {
        sessions.seedVirtualCall(ORG, {
          targetFamilyId: 'family-15',
          createdAt: recent(10),
        });
      }
      const seeded = sessions.rows.length;

      const unknown = await startCall(visitor().headers, '99');
      const empty = await startCall(visitor().headers, '50');
      const capped = await startCall(visitor().headers, '15');

      expect(unknown.status).toBe(409);
      expect(unknown.body).toEqual({
        statusCode: 409,
        code: 'house_unavailable',
        message:
          'No fue posible llamar a esa casa en este momento; pide ayuda en portería.',
      });
      for (const response of [empty, capped]) {
        expect(response.status).toBe(unknown.status);
        expect(response.body).toEqual(unknown.body);
        expect(Object.keys(response.headers).sort()).toEqual(
          Object.keys(unknown.headers).sort(),
        );
      }
      // Nothing was created and no OpenAI session was paid for.
      expect(sessions.rows).toHaveLength(seeded);
      expect(liveStart).not.toHaveBeenCalled();
      expectNoSlotsTaken();
    });

    it(`la llamada ${VIRTUAL_CALL_MAX_PER_HOUSE + 1} a la misma casa en la ventana se rechaza; a otra casa no`, async () => {
      for (let i = 0; i < VIRTUAL_CALL_MAX_PER_HOUSE; i++) {
        const caller = visitor();
        const sessionId = await startedSessionId(caller.headers, '15');
        const connection = lastConnection();
        connection.open();
        await endCall(caller.headers, sessionId).expect(204);
        await upstreamClosed(connection);
      }

      await startCall(visitor().headers, '15').expect(409);
      await startCall(visitor().headers, '20').expect(201);
    });

    it('pasada la ventana de la casa, se puede volver a llamar', async () => {
      const outside = recent(VIRTUAL_CALL_HOUSE_WINDOW_MS / 60_000 + 1);
      for (let i = 0; i < VIRTUAL_CALL_MAX_PER_HOUSE; i++) {
        sessions.seedVirtualCall(ORG, {
          targetFamilyId: 'family-15',
          createdAt: outside,
        });
      }

      await startCall(visitor().headers, '15').expect(201);
    });

    it('número ambiguo: la llamada se crea sin casa fijada, con las casas CANDIDATAS de ese número (solo a una de ellas se podrá fijar)', async () => {
      const response = await startCall(visitor().headers, '303').expect(201);

      expect(
        rowOf((response.body as { sessionId: string }).sessionId),
      ).toMatchObject({
        targetFamilyId: null,
        targetFamilyCandidates: ['family-a303', 'family-b303'],
        source: 'virtual-kiosk',
      });
    });
  });

  describe('cierre limpio: ningún camino deja cupos tomados', () => {
    it('rechazo por tope de la casa', async () => {
      await startCall(visitor().headers, '99').expect(409);

      expectNoSlotsTaken();
    });

    it('falla la base al crear la sesión', async () => {
      sessions.failNextSave = true;

      await startCall(visitor().headers).expect(500);

      expectNoSlotsTaken();
      expect(liveStart).not.toHaveBeenCalled();
    });

    it('falla OpenAI al crear la voz: la sesión queda cancelada', async () => {
      liveStart.mockRejectedValueOnce(new Error('upstream'));

      await startCall(visitor().headers).expect(500);

      expectNoSlotsTaken();
      expect(sessions.rows).toHaveLength(1);
      expect(sessions.rows[0].status).toBe(SessionStatus.CANCELLED);
    });

    it('falla el sideband al engancharse: se cierra upstream y se cancela la sesión', async () => {
      failNextConnection = true;

      await startCall(visitor().headers).expect(500);
      await settle();

      expectNoSlotsTaken();
      expect(closerClose).toHaveBeenCalledWith('live_u2_1');
      expect(sessions.rows[0].status).toBe(SessionStatus.CANCELLED);
    });

    it('el visitante cuelga: cierra en OpenAI y libera todo', async () => {
      const caller = visitor();
      const sessionId = await startedSessionId(caller.headers);
      const connection = lastConnection();
      connection.open();

      await endCall(caller.headers, sessionId).expect(204);
      await upstreamClosed(connection);

      expectNoSlotsTaken();
      expect(rowOf(sessionId).status).toBe(SessionStatus.COMPLETED);
      // Idempotent: a second end does not fail nor reopen anything.
      await endCall(caller.headers, sessionId).expect(204);
      expectNoSlotsTaken();
    });

    it('el celular se va (cierra la pestaña): OpenAI cierra la sesión y se libera todo', async () => {
      const sessionId = await startedSessionId(visitor().headers);
      const connection = lastConnection();
      connection.open();
      connection.receive({ type: 'session.started' });

      connection.receive({ type: 'session.closed', reason: 'remote_hangup' });
      await settle();

      expectNoSlotsTaken();
      expect(rowOf(sessionId).status).not.toBe(SessionStatus.ACTIVE);
    });

    it('el celular nunca conecta el audio: el plazo de conexión cierra la llamada', async () => {
      liveConfig.values.connectDeadlineSeconds = 0.05;
      const sessionId = await startedSessionId(visitor().headers);
      const connection = lastConnection();
      connection.open();

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(connection.closeRequests()).toBe(1);
      await upstreamClosed(connection);

      expectNoSlotsTaken();
      expect(rowOf(sessionId).status).toBe(SessionStatus.CANCELLED);
    });

    it('la llamada supera la duración máxima: el watchdog la cierra', async () => {
      liveConfig.values.maxCallSeconds = 0.05;
      const sessionId = await startedSessionId(visitor().headers);
      const connection = lastConnection();
      connection.open();
      connection.receive({ type: 'session.started' });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(connection.closeRequests()).toBe(1);
      await upstreamClosed(connection);

      expectNoSlotsTaken();
      expect(rowOf(sessionId).status).toBe(SessionStatus.TIMEOUT);
    });

    it('se cae el sideband sin session.closed: se cierra upstream y se libera todo', async () => {
      const sessionId = await startedSessionId(visitor().headers);
      const connection = lastConnection();
      connection.open();

      connection.drop();
      await settle();

      expectNoSlotsTaken();
      expect(closerClose).toHaveBeenCalledWith('live_u2_1');
      expect(rowOf(sessionId).status).toBe(SessionStatus.CANCELLED);
    });

    it('tras cada camino de error, el visitante puede volver a llamar', async () => {
      const caller = visitor();
      liveStart.mockRejectedValueOnce(new Error('upstream'));
      await startCall(caller.headers).expect(500);
      failNextConnection = true;
      await startCall(caller.headers).expect(500);

      await startCall(caller.headers).expect(201);
      expect(registry.visitorCallCount(VK)).toBe(1);
    });
  });

  describe('eventos en tiempo real: solo al celular dueño (socket /visitor)', () => {
    it('el fin de la llamada llega al dueño y a nadie más; nunca al namespace /hub', async () => {
      const owner = visitor();
      const neighbour = visitor();
      const ownerSocket = await connectSocket(owner.token);
      const neighbourSocket = await connectSocket(neighbour.token);
      const sessionId = await startedSessionId(owner.headers);
      const connection = lastConnection();
      connection.open();

      await endCall(owner.headers, sessionId).expect(204);
      await upstreamClosed(connection);

      expect(voiceEvents(ownerSocket)).toEqual([
        { type: 'call_ended', sessionId, reason: 'closed' },
      ]);
      expect(neighbourSocket.emit).not.toHaveBeenCalled();
      expect(hubGateway.sendVoiceEvent).not.toHaveBeenCalled();
    });

    it('dos llamadas a la vez: cada celular recibe solo los eventos de la suya', async () => {
      const a = visitor();
      const b = visitor();
      const socketA = await connectSocket(a.token);
      const socketB = await connectSocket(b.token);
      const sessionA = await startedSessionId(a.headers, '15');
      const connectionA = lastConnection();
      const sessionB = await startedSessionId(b.headers, '20');
      const connectionB = lastConnection();
      connectionA.open();
      connectionB.open();

      await upstreamClosed(connectionB);
      await upstreamClosed(connectionA);

      expect(voiceEvents(socketA).map((event) => event.sessionId)).toEqual([
        sessionA,
      ]);
      expect(voiceEvents(socketB).map((event) => event.sessionId)).toEqual([
        sessionB,
      ]);
    });

    it('la llamada del kiosko fijo sigue yendo a /hub y nunca a un celular', async () => {
      const bystander = await connectSocket(visitor().token);
      const sessionId = await startedSessionId(asKiosk());
      const connection = lastConnection();
      connection.open();

      await upstreamClosed(connection);

      expect(hubGateway.sendVoiceEvent).toHaveBeenCalledWith(
        { hubId: 'kiosk-1', organizationId: ORG },
        { type: 'call_ended', sessionId, reason: 'closed' },
      );
      expect(bystander.emit).not.toHaveBeenCalled();
    });
  });

  describe('rotar o deshabilitar el afiche corta todo de inmediato', () => {
    /** What `VirtualAccessService.rotate` does: new token, cache out, sockets and calls cut. */
    function rotatePoster(): void {
      hubs[VK] = {
        ...hubs[VK],
        publicAccessToken: 'NuevoTokenDelAfiche000',
      };
      stateCache.invalidate(VK);
      visitorGateway.revokeHub(VK, 'rotate');
    }

    it('socket cortado, llamada cerrándose y la sesión de visitante deja de servir por HTTP', async () => {
      const caller = visitor();
      const otherCondo = visitor(OTHER_VK, OTHER_ORG, OTHER_ACCESS);
      const socket = await connectSocket(caller.token);
      const otherSocket = await connectSocket(otherCondo.token);
      const sessionId = await startedSessionId(caller.headers);
      const connection = lastConnection();
      connection.open();
      const otherSession = await startedSessionId(otherCondo.headers);
      const otherConnection = lastConnection();
      otherConnection.open();

      rotatePoster();

      expect(socket.disconnected).toBe(true);
      expect(connection.closeRequests()).toBe(1);
      await status(caller.headers, sessionId).expect(401);
      await startCall(caller.headers).expect(401);
      // Another condominium is untouched.
      expect(otherSocket.disconnected).toBe(false);
      expect(otherConnection.closeRequests()).toBe(0);
      await status(otherCondo.headers, otherSession).expect(201);

      await upstreamClosed(connection);
      expect(registry.visitorCallCount(VK)).toBe(0);
      expect(rowOf(sessionId).status).toBe(SessionStatus.CANCELLED);
    });

    it('corta TODAS las llamadas de visitantes del condominio, no solo una', async () => {
      await startCall(visitor().headers, '15').expect(201);
      const first = lastConnection();
      await startCall(visitor().headers, '20').expect(201);
      const second = lastConnection();
      first.open();
      second.open();

      rotatePoster();

      expect(first.closeRequests()).toBe(1);
      expect(second.closeRequests()).toBe(1);
    });

    it('no corta la llamada del kiosko fijo del mismo condominio', async () => {
      await startCall(asKiosk()).expect(201);
      const kioskConnection = lastConnection();
      kioskConnection.open();

      rotatePoster();

      expect(kioskConnection.closeRequests()).toBe(0);
    });

    it('rotado mientras la llamada aún se creaba: no llega a engancharse y no queda nada vivo', async () => {
      liveStart.mockImplementationOnce(() => {
        // The poster is rotated while OpenAI is creating the session.
        visitorGateway.revokeHub(VK, 'rotate');
        return Promise.resolve({
          liveSessionId: 'live_u2_revocada',
          sdpAnswer: 'ANSWER',
          outcomeNonce: 'a1b2c3d4',
        });
      });

      await startCall(visitor().headers).expect(403);
      await settle();

      expectNoSlotsTaken();
      expect(connections).toHaveLength(0);
      expect(closerClose).toHaveBeenCalledWith('live_u2_revocada');
      expect(sessions.rows[0].status).toBe(SessionStatus.CANCELLED);
    });
  });

  describe('auditoría y privacidad', () => {
    it('llamada iniciada y rechazada: canal, visitorId e IP; sin SDP, respuesta de audio ni tokens', async () => {
      const caller = visitor();
      const ip = '203.0.113.77';
      await startCall(caller.headers, '15', ip).expect(201);
      await startCall(visitor().headers, '99', '203.0.113.78').expect(409);

      const entries = (
        auditLog.mock.calls as Array<[Record<string, unknown>]>
      ).map(([entry]) => entry);
      expect(entries).toHaveLength(2);
      expect(entries[0]).toMatchObject({
        organizationId: ORG,
        metadata: { ip },
        newValue: {
          channel: 'virtual-kiosk',
          source: 'virtual-kiosk',
          visitorId: caller.visitorId,
          hubId: VK,
          result: 'started',
        },
      });
      expect(entries[1]).toMatchObject({
        metadata: { ip: '203.0.113.78' },
        newValue: { result: 'rejected', reason: 'house_unknown' },
      });

      const written = JSON.stringify([
        auditLog.mock.calls,
        notify.mock.calls,
        logSpies.map((spy) => spy.mock.calls as unknown[]),
      ]);
      expect(written).not.toContain('m=audio');
      expect(written).not.toContain('ANSWER');
      expect(written).not.toContain(caller.token);
      expect(written).not.toContain(ACCESS);
      expect(written).not.toContain('sk-test');
    });
  });
});
