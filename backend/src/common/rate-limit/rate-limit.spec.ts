import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AgentController } from '../../agent/agent.controller';
import { PendingActionsController } from '../../agent/pending-actions.controller';
import { AuthController } from '../../auth/auth.controller';
import { AuthGuard } from '../../auth/auth.guard';
import { AuthorizationGuard } from '../../auth/guards/authorization.guard';
import { CameraViewGuard } from '../../cameras/guards/camera-view.guard';
import { ConciergeDeviceController } from '../../digital-concierge/concierge-device.controller';
import { ConciergeResponseController } from '../../digital-concierge/concierge-response.controller';
import { DigitalConciergeController } from '../../digital-concierge/digital-concierge.controller';
import { KioskQrController } from '../../digital-concierge/kiosk-qr.controller';
import { LiveVoiceController } from '../../digital-concierge/live-voice.controller';
import { DirectCallController } from '../../digital-concierge/direct-call/direct-call.controller';
import { VirtualAccessController } from '../../digital-concierge/virtual-access/virtual-access.controller';
import { EntranceCamerasController } from '../../digital-concierge/entrance-cameras/entrance-cameras.controller';
import { VisitorSessionController } from '../../digital-concierge/virtual-access/visitor-session.controller';
import { MediamtxAuthController } from '../../mediamtx/auth/mediamtx-auth.controller';
import { StreamsController } from '../../streams/streams.controller';
import { AccessControlController } from '../../hub/access-control.controller';
import { DetectionsController } from '../../detections/detections.controller';
import { PrivacyController } from '../../privacy/privacy.controller';
import { PedestrianPassagesController } from '../../pedestrian-passages/pedestrian-passages.controller';
import { GateSafetyController } from '../../gate-safety/gate-safety.controller';
import { UsersController } from '../../users/users.controller';
import { VisitsController } from '../../visits/visits.controller';
import { VehiclesController } from '../../vehicles/vehicles.controller';
import { HomeController } from '../../home/home.controller';
import { BiometricsController } from '../../biometrics/biometrics.controller';
import { FaceGalleryController } from '../../biometrics/face-gallery.controller';
import { FeedbackController } from '../../feedback/feedback.controller';
import { FaceReviewController } from '../../biometrics/face-review.controller';
import { ServiceApiKeyGuard } from '../../auth/guards/service-api-key.guard';
import {
  DEFAULT_THROTTLER_NAME,
  RATE_LIMIT_POLICIES,
  THROTTLER_MODULE_OPTIONS,
  type RateLimitPolicyName,
} from './rate-limit.policies';
import {
  RATE_LIMIT_VISITOR_SCOPE_KEY,
  rateLimitTracker,
  VigiliaThrottlerGuard,
} from './vigilia-throttler.guard';

// `AgentController` arrastra el AI SDK (ESM-only): no se usa acá, solo se
// leen los metadatos de sus rutas.
jest.mock('ai', () => ({ tool: jest.fn(), ToolLoopAgent: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));

/** Metadatos que `@Throttle` deja en el handler (claves de @nestjs/throttler). */
const THROTTLER_LIMIT_KEY = `THROTTLER:LIMIT${DEFAULT_THROTTLER_NAME}`;
const THROTTLER_TTL_KEY = `THROTTLER:TTL${DEFAULT_THROTTLER_NAME}`;

type Handler = (...args: never[]) => unknown;

function handlerOf(controller: { prototype: object }, method: string): Handler {
  const handler = (controller.prototype as Record<string, unknown>)[method];
  if (typeof handler !== 'function') {
    throw new Error(`${method} no es un handler`);
  }
  return handler as Handler;
}

function methodGuards(handler: Handler): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ?? [];
}

/**
 * Fase 4 · P4.B (D9): cada ruta sensible tiene su política, el throttler es
 * el ÚLTIMO guard del método (corre después de la autenticación) y el
 * contador es por hub, usuario o IP.
 */
describe('Rate limit (Fase 4 · P4.B, D9)', () => {
  const ROUTES: Array<
    [string, { name: string; prototype: object }, string, RateLimitPolicyName]
  > = [
    [
      'POST /concierge/session/start',
      DigitalConciergeController,
      'startSession',
      'concierge-session-start',
    ],
    [
      'POST /concierge/session/:id/execute-tool',
      DigitalConciergeController,
      'executeTool',
      'concierge-execute-tool',
    ],
    [
      'POST /concierge/session/:id/status',
      DigitalConciergeController,
      'getSessionStatus',
      'concierge-status',
    ],
    [
      'POST /concierge/session/:id/end',
      DigitalConciergeController,
      'endSession',
      'concierge-session',
    ],
    [
      'POST /concierge/agent-config/:houseNumber',
      DigitalConciergeController,
      'getAgentConfig',
      'concierge-session',
    ],
    [
      'POST /concierge/context/:houseNumber',
      DigitalConciergeController,
      'getHouseContext',
      'concierge-session',
    ],
    [
      'GET /concierge/session/:id/request',
      ConciergeResponseController,
      'requestDetail',
      'concierge-status',
    ],
    [
      'POST /concierge/session/:id/respond',
      ConciergeResponseController,
      'respond',
      'concierge-respond',
    ],
    [
      'GET /concierge/device',
      ConciergeDeviceController,
      'getDevice',
      'concierge-device',
    ],
    ['POST /concierge/agent/chat', AgentController, 'chat', 'agent-chat'],
    [
      'POST /auth/check-password',
      AuthController,
      'checkPassword',
      'auth-password',
    ],
    [
      'POST /auth/update-password',
      AuthController,
      'updateCurrentUserPassword',
      'auth-password',
    ],
    [
      'POST /auth/forgot-password',
      AuthController,
      'forgotPassword',
      'auth-public',
    ],
    [
      'POST /auth/reset-password',
      AuthController,
      'updatePasswordWithToken',
      'auth-public',
    ],
    [
      'POST /auth/request-code',
      AuthController,
      'requestConfirmationCode',
      'auth-public',
    ],
    [
      'POST /auth/confirm-account',
      AuthController,
      'confirmAccount',
      'auth-public',
    ],
    [
      'POST /auth/onboarding/accept-privacy',
      AuthController,
      'acceptPrivacy',
      'auth-onboarding',
    ],
    [
      'POST /auth/profile',
      AuthController,
      'updateProfile',
      'auth-profile-update',
    ],
    [
      'POST /auth/email-change',
      AuthController,
      'requestEmailChange',
      'auth-password',
    ],
    [
      'GET /auth/email-change',
      AuthController,
      'getPendingEmailChange',
      'auth-email-change-pending',
    ],
    [
      'DELETE /auth/email-change',
      AuthController,
      'cancelEmailChange',
      'auth-email-change-pending',
    ],
    [
      'POST /auth/email-change/confirm',
      AuthController,
      'confirmEmailChange',
      'auth-email-change-confirm',
    ],
    ['PATCH /users/:id', UsersController, 'update', 'users-update'],
    [
      'POST /users/:id/resend-activation',
      UsersController,
      'resendActivation',
      'users-resend-activation',
    ],
    [
      'POST /auth/validate-token',
      AuthController,
      'validateToken',
      'auth-token-validate',
    ],
    [
      'POST /concierge/pending-actions/:id/approve',
      PendingActionsController,
      'approve',
      'pending-action-resolve',
    ],
    [
      'POST /concierge/pending-actions/:id/reject',
      PendingActionsController,
      'reject',
      'pending-action-resolve',
    ],
    [
      'POST /internal/mediamtx/auth',
      MediamtxAuthController,
      'authorize',
      'mediamtx-auth',
    ],
    [
      'GET /auth/me/data-export',
      AuthController,
      'exportMyData',
      'privacy-data-export',
    ],
    ['POST /privacy/erasure', PrivacyController, 'erase', 'privacy-erasure'],
    [
      'POST /access/manual-open',
      AccessControlController,
      'manualOpen',
      'access-manual-open',
    ],
    [
      'PATCH /detections/pending/:id/respond',
      DetectionsController,
      'respondToPendingDetection',
      'detection-approve',
    ],
    ['POST /streams/whep', StreamsController, 'whep', 'streams-whep'],
    ['POST /visits/lookup', VisitsController, 'lookup', 'visits-lookup'],
    ['GET /home/admin', HomeController, 'getAdmin', 'home-summary'],
    ['GET /home/resident', HomeController, 'getResident', 'home-summary'],
    ['GET /vehicles', VehiclesController, 'list', 'vehicles-read'],
    ['GET /vehicles/stats', VehiclesController, 'stats', 'vehicles-read'],
    [
      'GET /vehicles/:id/passages',
      VehiclesController,
      'passages',
      'vehicles-read',
    ],
    [
      'GET /visits/qr/:qrCode',
      VisitsController,
      'findByQRCode',
      'visits-lookup',
    ],
    [
      'POST /visits/validate',
      VisitsController,
      'validateAccess',
      'visits-lookup',
    ],
    [
      'POST /pedestrian-passages',
      PedestrianPassagesController,
      'createPassage',
      'pedestrian-passage-ingest',
    ],
    [
      'GET /pedestrian-passages/:id/face',
      PedestrianPassagesController,
      'getPassageFace',
      'pedestrian-passage-face-read',
    ],
    [
      'GET /pedestrian-passages/:id/snapshot',
      PedestrianPassagesController,
      'getPassageSnapshot',
      'pedestrian-passage-snapshot-read',
    ],
    [
      'POST /gate-safety/presence',
      GateSafetyController,
      'reportPresence',
      'gate-safety-presence',
    ],
    [
      'GET /gate-safety/status',
      GateSafetyController,
      'getStatus',
      'gate-safety-status',
    ],
    [
      'GET /biometrics/me',
      BiometricsController,
      'getState',
      'biometrics-state',
    ],
    [
      'POST /biometrics/me/consent',
      BiometricsController,
      'grantConsent',
      'biometrics-state',
    ],
    [
      'DELETE /biometrics/me/consent',
      BiometricsController,
      'revokeConsent',
      'biometrics-state',
    ],
    [
      'POST /biometrics/me/enrollments',
      BiometricsController,
      'enroll',
      'biometrics-enroll',
    ],
    [
      'DELETE /biometrics/me/enrollments/:id',
      BiometricsController,
      'deleteEnrollment',
      'biometrics-state',
    ],
    [
      'GET /biometrics/me/enrollments/:id/image',
      BiometricsController,
      'getImage',
      'biometrics-image-read',
    ],
    [
      'GET /biometrics/users',
      BiometricsController,
      'listUsers',
      'biometrics-admin',
    ],
    [
      'DELETE /biometrics/users/:userId/consent',
      BiometricsController,
      'revokeForUser',
      'biometrics-admin',
    ],
    [
      'GET /biometrics/review/passages',
      FaceReviewController,
      'listPassages',
      'biometrics-review',
    ],
    [
      'GET /biometrics/review/metrics',
      FaceReviewController,
      'metrics',
      'biometrics-review',
    ],
    [
      'GET /biometrics/review/duplicates',
      FaceReviewController,
      'duplicates',
      'biometrics-review-duplicates',
    ],
    [
      'GET /biometrics/review/people',
      FaceReviewController,
      'people',
      'biometrics-review-people',
    ],
    [
      'GET /biometrics/review/passages/:passageId/proposal',
      FaceReviewController,
      'proposal',
      'biometrics-review-proposal',
    ],
    [
      'GET /biometrics/review/passages/:passageId/shots/:position',
      FaceReviewController,
      'shot',
      'biometrics-review-shot',
    ],
    [
      'GET /biometrics/review/people/:userId/camera-vectors',
      FaceReviewController,
      'listCameraVectors',
      'biometrics-review-people',
    ],
    [
      'DELETE /biometrics/review/people/:userId/camera-vectors',
      FaceReviewController,
      'retractAllCameraVectors',
      'biometrics-review',
    ],
    [
      'DELETE /biometrics/review/people/:userId/camera-vectors/:enrollmentId',
      FaceReviewController,
      'retractOneCameraVector',
      'biometrics-review',
    ],
    [
      'POST /biometrics/derived/regenerate',
      BiometricsController,
      'regenerateDerived',
      'biometrics-derived',
    ],
    [
      'PUT /biometrics/review/passages/:passageId',
      FaceReviewController,
      'reviewPassage',
      'biometrics-review',
    ],
    [
      'GET /workers/face-gallery',
      FaceGalleryController,
      'getFaceGallery',
      'face-gallery-read',
    ],
    ['POST /feedback', FeedbackController, 'send', 'feedback-send'],
    [
      'POST /concierge/qr/redeem',
      KioskQrController,
      'redeem',
      'concierge-qr-redeem',
    ],
    [
      'POST /concierge/voice/sessions',
      LiveVoiceController,
      'createSession',
      'concierge-session-start',
    ],
    [
      'POST /concierge/voice/sessions/:sessionId/end',
      LiveVoiceController,
      'endSession',
      'concierge-session',
    ],
    [
      'POST /concierge/session/:sessionId/direct-call',
      DirectCallController,
      'start',
      'concierge-direct-call',
    ],
    [
      'POST /concierge/session/:sessionId/direct-call/end',
      DirectCallController,
      'end',
      'concierge-direct-call',
    ],
    [
      'POST /concierge/session/:sessionId/direct-call/whip',
      DirectCallController,
      'whip',
      'concierge-direct-call',
    ],
    [
      'POST /concierge/session/:sessionId/direct-call/whep',
      DirectCallController,
      'whep',
      'concierge-direct-call',
    ],
    [
      'POST /concierge/session/:sessionId/direct-call/entrance-camera/whep',
      DirectCallController,
      'watchEntranceCamera',
      'concierge-direct-call',
    ],
    [
      'POST /concierge/visitor/sessions',
      VisitorSessionController,
      'open',
      'concierge-visitor-session',
    ],
    [
      'GET /concierge/virtual-access',
      VirtualAccessController,
      'getStatus',
      'concierge-virtual-access-manage',
    ],
    [
      'POST /concierge/virtual-access/enable',
      VirtualAccessController,
      'enable',
      'concierge-virtual-access-manage',
    ],
    [
      'POST /concierge/virtual-access/rotate',
      VirtualAccessController,
      'rotate',
      'concierge-virtual-access-manage',
    ],
    [
      'POST /concierge/virtual-access/disable',
      VirtualAccessController,
      'disable',
      'concierge-virtual-access-manage',
    ],
    [
      'GET /concierge/entrance-cameras',
      EntranceCamerasController,
      'overview',
      'concierge-virtual-access-manage',
    ],
    [
      'PUT /concierge/entrance-cameras/:kioskId',
      EntranceCamerasController,
      'update',
      'concierge-virtual-access-manage',
    ],
  ];

  /** Controllers con rutas limitadas (y donde se buscan rutas sin declarar). */
  const CONTROLLERS: Array<{ name: string; prototype: object }> = [
    DigitalConciergeController,
    ConciergeResponseController,
    ConciergeDeviceController,
    AgentController,
    AuthController,
    UsersController,
    PendingActionsController,
    MediamtxAuthController,
    PrivacyController,
    AccessControlController,
    DetectionsController,
    PedestrianPassagesController,
    GateSafetyController,
    StreamsController,
    VisitsController,
    VehiclesController,
    HomeController,
    BiometricsController,
    FaceReviewController,
    FaceGalleryController,
    FeedbackController,
    KioskQrController,
    LiveVoiceController,
    DirectCallController,
    VisitorSessionController,
    VirtualAccessController,
    EntranceCamerasController,
  ];

  it('exactamente estas 82 rutas tienen @RateLimit (ninguna sin declarar en la tabla)', () => {
    const limited = CONTROLLERS.flatMap((controller) =>
      Object.getOwnPropertyNames(controller.prototype)
        .filter((method) => method !== 'constructor')
        .filter(
          (method) =>
            Reflect.getMetadata(
              THROTTLER_LIMIT_KEY,
              handlerOf(controller, method),
            ) !== undefined,
        )
        .map((method) => `${controller.name}.${method}`),
    ).sort();

    expect(limited).toEqual(
      ROUTES.map(
        ([, controller, method]) => `${controller.name}.${method}`,
      ).sort(),
    );
    expect(limited).toHaveLength(82);
  });

  it.each(ROUTES)(
    '%s usa la política esperada y el throttler es el último guard del método',
    (_route, controller, method, policy) => {
      const handler = handlerOf(controller, method);

      expect(Reflect.getMetadata(THROTTLER_LIMIT_KEY, handler)).toBe(
        RATE_LIMIT_POLICIES[policy].limit,
      );
      expect(Reflect.getMetadata(THROTTLER_TTL_KEY, handler)).toBe(
        RATE_LIMIT_POLICIES[policy].ttl,
      );
      const guards = methodGuards(handler);
      expect(guards[guards.length - 1]).toBe(VigiliaThrottlerGuard);
    },
  );

  it.each([
    'checkPassword',
    'updateCurrentUserPassword',
    'exportMyData',
    'requestEmailChange',
    'getPendingEmailChange',
    'cancelEmailChange',
  ])(
    'AuthController.%s: AuthGuard corre ANTES del throttler (cuenta por usuario)',
    (method) => {
      const guards = methodGuards(handlerOf(AuthController, method));

      expect(guards).toEqual([AuthGuard, VigiliaThrottlerGuard]);
    },
  );

  it('las políticas de la decisión D9', () => {
    const minute = 60_000;
    expect(RATE_LIMIT_POLICIES).toEqual({
      'concierge-session-start': { limit: 6, ttl: minute },
      'concierge-execute-tool': { limit: 60, ttl: minute },
      'concierge-status': { limit: 40, ttl: minute },
      'concierge-respond': { limit: 10, ttl: minute },
      'concierge-device': { limit: 10, ttl: minute },
      'concierge-qr-redeem': { limit: 10, ttl: minute },
      'concierge-visitor-session': { limit: 10, ttl: minute },
      'concierge-virtual-access-manage': { limit: 20, ttl: minute },
      'concierge-session': { limit: 30, ttl: minute },
      'concierge-direct-call': { limit: 60, ttl: minute },
      'agent-chat': { limit: 20, ttl: minute },
      'pending-action-resolve': { limit: 20, ttl: minute },
      'auth-password': { limit: 5, ttl: 15 * minute },
      'auth-public': { limit: 5, ttl: 15 * minute },
      'auth-token-validate': { limit: 20, ttl: 15 * minute },
      'auth-email-change-confirm': { limit: 10, ttl: 15 * minute },
      'auth-email-change-pending': { limit: 60, ttl: minute },
      'auth-onboarding': { limit: 20, ttl: 15 * minute },
      'auth-profile-update': { limit: 20, ttl: 60 * minute },
      'users-update': { limit: 60, ttl: 60 * minute },
      'mediamtx-auth': { limit: 3000, ttl: minute },
      'streams-whep': { limit: 120, ttl: minute },
      'privacy-data-export': { limit: 5, ttl: 60 * minute },
      'privacy-erasure': { limit: 20, ttl: 60 * minute },
      'access-manual-open': { limit: 6, ttl: minute },
      'home-summary': { limit: 60, ttl: minute },
      'detection-approve': { limit: 10, ttl: minute },
      'pedestrian-passage-ingest': { limit: 60, ttl: minute },
      'gate-safety-presence': { limit: 2400, ttl: minute },
      'gate-safety-status': { limit: 300, ttl: minute },
      'visits-lookup': { limit: 60, ttl: minute },
      'vehicles-read': { limit: 120, ttl: minute },
      'pedestrian-passage-face-read': { limit: 120, ttl: minute },
      'pedestrian-passage-snapshot-read': { limit: 300, ttl: minute },
      'users-resend-activation': { limit: 10, ttl: 15 * minute },
      'notifications-test': { limit: 10, ttl: minute },
      'notifications-push-register': { limit: 30, ttl: minute },
      'notifications-push-test': { limit: 5, ttl: minute },
      'notifications-push-release': { limit: 20, ttl: minute },
      'household-invite': { limit: 10, ttl: 60 * minute },
      'household-resend-activation': { limit: 10, ttl: 60 * minute },
      'biometrics-enroll': { limit: 30, ttl: 10 * minute },
      'biometrics-state': { limit: 60, ttl: minute },
      'biometrics-image-read': { limit: 120, ttl: minute },
      'biometrics-admin': { limit: 60, ttl: minute },
      'biometrics-review': { limit: 60, ttl: minute },
      'biometrics-review-duplicates': { limit: 6, ttl: minute },
      'biometrics-review-people': { limit: 60, ttl: minute },
      'biometrics-review-proposal': { limit: 120, ttl: minute },
      'biometrics-review-shot': { limit: 300, ttl: minute },
      'biometrics-derived': { limit: 6, ttl: minute },
      'face-gallery-read': { limit: 30, ttl: minute },
      'feedback-send': { limit: 5, ttl: 60 * minute },
    });
  });

  it('POST /streams/whep: AuthGuard, AuthorizationGuard (clase) y CameraViewGuard corren ANTES del throttler (cuenta por usuario)', () => {
    const classGuards =
      (Reflect.getMetadata(GUARDS_METADATA, StreamsController) as unknown[]) ??
      [];

    expect(classGuards).toEqual([AuthGuard, AuthorizationGuard]);
    expect(methodGuards(handlerOf(StreamsController, 'whep'))).toEqual([
      CameraViewGuard,
      VigiliaThrottlerGuard,
    ]);
    expect(RATE_LIMIT_POLICIES['streams-whep']).toEqual({
      limit: 120,
      ttl: 60_000,
    });
    expect(rateLimitTracker({ user: { id: 'u1' }, ip: '10.0.0.1' })).toBe(
      'user:u1',
    );
  });

  it('mediamtx-auth queda muy por encima de streams-whep (un usuario no agota el contador compartido)', () => {
    expect(RATE_LIMIT_POLICIES['mediamtx-auth'].limit).toBeGreaterThanOrEqual(
      RATE_LIMIT_POLICIES['streams-whep'].limit * 10,
    );
  });

  it('POST /pedestrian-passages: ServiceApiKeyGuard corre ANTES del throttler (cuenta por API key)', () => {
    const guards = methodGuards(
      handlerOf(PedestrianPassagesController, 'createPassage'),
    );

    expect(guards).toEqual([ServiceApiKeyGuard, VigiliaThrottlerGuard]);
  });

  it('un solo throttler registrado (default): no se apilan límites', () => {
    expect(THROTTLER_MODULE_OPTIONS).toEqual([
      expect.objectContaining({ name: DEFAULT_THROTTLER_NAME }),
    ]);
  });

  describe('rateLimitTracker', () => {
    it('hub autenticado -> hub:<hubId> (gana sobre usuario e IP)', () => {
      expect(
        rateLimitTracker({
          hub: { hubId: 'kiosk-1' },
          user: { id: 'user-1' },
          ip: '10.0.0.1',
        }),
      ).toBe('hub:kiosk-1');
    });

    it('sesión humana -> user:<id>', () => {
      expect(rateLimitTracker({ user: { id: 'user-1' }, ip: '10.0.0.1' })).toBe(
        'user:user-1',
      );
    });

    it('API key de servicio verificada -> key:<keyId> (gana sobre la IP; el usuario y el hub, sobre la key)', () => {
      expect(
        rateLimitTracker({
          serviceKey: { keyId: 'key-1', organizationId: 'o', ownerUserId: 'u' },
          ip: '10.0.0.1',
        }),
      ).toBe('key:key-1');
      expect(
        rateLimitTracker({
          serviceKey: { keyId: 'key-1' },
          user: { id: 'user-1' },
        }),
      ).toBe('user:user-1');
      expect(
        rateLimitTracker({ serviceKey: { keyId: '' }, ip: '10.0.0.1' }),
      ).toBe('ip:10.0.0.1');
    });

    it('sesión de visitante -> ip:<req.ip> (NO hub:<hubId>: todos los celulares comparten el hub)', () => {
      expect(
        rateLimitTracker({
          hub: { hubId: 'vk-1', type: 'virtual-kiosk' },
          visitor: { visitorId: 'v-1' },
          ip: '203.0.113.7',
        }),
      ).toBe('ip:203.0.113.7');
      expect(
        rateLimitTracker({
          hub: { hubId: 'vk-1' },
          visitor: { visitorId: 'v-2' },
          ip: '203.0.113.8',
        }),
      ).toBe('ip:203.0.113.8');
      // Sin visitante, el hub sigue ganando (kiosco físico).
      expect(
        rateLimitTracker({ hub: { hubId: 'kiosk-1' }, ip: '203.0.113.7' }),
      ).toBe('hub:kiosk-1');
    });

    it("visitorScope 'session' (llamada directa) -> visitor:<visitorId>:session:<sessionId>, no la IP (CGNAT)", () => {
      const phoneA = {
        hub: { hubId: 'vk-1' },
        visitor: { visitorId: 'v-1' },
        params: { sessionId: 's-1' },
        ip: '100.64.0.1',
      };
      const phoneB = {
        ...phoneA,
        visitor: { visitorId: 'v-2' },
        params: { sessionId: 's-2' },
      };
      expect(rateLimitTracker(phoneA, 'session')).toBe(
        'visitor:v-1:session:s-1',
      );
      expect(rateLimitTracker(phoneB, 'session')).toBe(
        'visitor:v-2:session:s-2',
      );
      // Sin :sessionId en la ruta, o con el alcance por defecto: por IP.
      expect(rateLimitTracker({ ...phoneA, params: {} }, 'session')).toBe(
        'ip:100.64.0.1',
      );
      expect(rateLimitTracker(phoneA)).toBe('ip:100.64.0.1');
      // Un humano o un kiosco fijo no cambian.
      expect(
        rateLimitTracker(
          { user: { id: 'u1' }, params: { sessionId: 's-1' } },
          'session',
        ),
      ).toBe('user:u1');
      expect(
        rateLimitTracker(
          { hub: { hubId: 'kiosk-1' }, params: { sessionId: 's-1' } },
          'session',
        ),
      ).toBe('hub:kiosk-1');
      // Un id de sesión gigante se acota.
      expect(
        rateLimitTracker(
          { ...phoneA, params: { sessionId: 'x'.repeat(500) } },
          'session',
        ).length,
      ).toBeLessThan(100);
    });

    it.each(['end', 'whip', 'whep'] as const)(
      "las rutas del visitante de la llamada directa (%s) cuentan por visitorScope 'session'; tomarla (start) no",
      (method) => {
        const handler = handlerOf(DirectCallController, method);
        expect(
          Reflect.getMetadata(RATE_LIMIT_VISITOR_SCOPE_KEY, handler) as unknown,
        ).toBe('session');
        expect(
          Reflect.getMetadata(
            RATE_LIMIT_VISITOR_SCOPE_KEY,
            handlerOf(DirectCallController, 'start'),
          ) as unknown,
        ).toBeUndefined();
      },
    );

    it('sin identidad -> ip:<req.ip>', () => {
      expect(rateLimitTracker({ ip: '10.0.0.1' })).toBe('ip:10.0.0.1');
    });

    it('sin identidad ni IP -> balde común ip:unknown', () => {
      expect(rateLimitTracker({})).toBe('ip:unknown');
      expect(rateLimitTracker({ user: { id: '' }, hub: {} })).toBe(
        'ip:unknown',
      );
    });
  });
});
