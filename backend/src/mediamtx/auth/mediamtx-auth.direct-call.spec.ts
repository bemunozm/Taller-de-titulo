import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { Camera } from '../../cameras/entities/camera.entity';
import {
  DirectCallRegistry,
  type DirectCallRecord,
} from '../../digital-concierge/direct-call/direct-call.registry';
import { SessionStatus } from '../../digital-concierge/entities/concierge-session.entity';
import {
  DIRECT_CALL_CREDENTIAL_TTL_SECONDS,
  DIRECT_CALL_MEDIAMTX_USER_PREFIX,
  type DirectCallMediamtxAction,
  directCallPath,
  isDirectCallNamespace,
  mintDirectCallCredential,
  parseDirectCallPath,
  verifyDirectCallCredential,
} from '../direct-call-credentials';
import { MEDIAMTX_AUTH_USER } from '../mediamtx-credentials';
import {
  type MediamtxAuthDecision,
  MediamtxAuthService,
} from './mediamtx-auth.service';

const AUTH_SECRET = 'Hq4Vt8Zm2Lc7Rx1Nw5Kp9Bd3Fs6Gy0JaTe';
const CALL_ID = '0d6a3c1e-8a4b-4f2e-9c1d-7b5e3a2f1c0d';
const OTHER_CALL_ID = '1e7b4d2f-9b5c-4a3f-8d2e-8c6f4b3a2d1e';
const VISITOR_PATH = directCallPath(CALL_ID, 'visitor');
const RESIDENT_PATH = directCallPath(CALL_ID, 'resident');

function record(
  callId: string,
  phase: DirectCallRecord['phase'],
): DirectCallRecord {
  return {
    callId,
    conciergeSessionId: `session-${callId.slice(0, 4)}`,
    organizationId: 'org-1',
    hubId: 'kiosk-1',
    residentUserId: 'resident-1',
    notifiedResidentIds: ['resident-1'],
    visitorTarget: { kind: 'hub', hubId: 'kiosk-1', organizationId: 'org-1' },
    deviceKey: 'kiosk-1',
    startedAt: Date.now(),
    requestExpiresAt: Date.now() + 60_000,
    closeSession: (status: SessionStatus) => Promise.resolve(void status),
    phase,
    published: { visitor: false, resident: false },
    resources: new Map(),
    entranceCameras: [],
    cameraResource: null,
    connectedAt: null,
    endedAt: null,
    endCause: null,
    decided: false,
    voiceHandedOff: true,
    connectTimer: null,
    maxTimer: null,
    pendingTimer: null,
  };
}

describe('direct-call-credentials', () => {
  const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

  it('parsea solo call/<uuid>/visitor|resident', () => {
    expect(parseDirectCallPath(VISITOR_PATH)).toEqual({
      callId: CALL_ID,
      side: 'visitor',
    });
    expect(parseDirectCallPath(RESIDENT_PATH)).toEqual({
      callId: CALL_ID,
      side: 'resident',
    });
    for (const bad of [
      'call/abc/visitor',
      `call/${CALL_ID}/other`,
      `call/${CALL_ID}/visitor/extra`,
      `x/call/${CALL_ID}/visitor`,
      `call/${CALL_ID.toUpperCase()}/visitor`,
      'porton-a',
    ]) {
      expect(parseDirectCallPath(bad)).toBeNull();
    }
    expect(isDirectCallNamespace('call/x')).toBe(true);
    expect(isDirectCallNamespace('calle-norte')).toBe(false);
  });

  it('la credencial vale solo para ESE path y ESA acción, y vence', () => {
    const credential = mintDirectCallCredential(
      AUTH_SECRET,
      VISITOR_PATH,
      'publish',
      NOW,
    );
    expect(credential.user).toBe(
      `${DIRECT_CALL_MEDIAMTX_USER_PREFIX}${NOW / 1000 + DIRECT_CALL_CREDENTIAL_TTL_SECONDS}`,
    );
    const check = (
      path: string,
      action: DirectCallMediamtxAction,
      now = NOW,
      password = credential.password,
      user = credential.user,
    ) =>
      verifyDirectCallCredential(
        AUTH_SECRET,
        { user, password, path, action },
        now,
      );

    expect(check(VISITOR_PATH, 'publish')).toEqual({ valid: true });
    expect(check(RESIDENT_PATH, 'publish')).toEqual({
      valid: false,
      reason: 'bad',
    });
    expect(check(VISITOR_PATH, 'read')).toEqual({
      valid: false,
      reason: 'bad',
    });
    expect(
      check(
        VISITOR_PATH,
        'publish',
        NOW + (DIRECT_CALL_CREDENTIAL_TTL_SECONDS + 1) * 1000,
      ),
    ).toEqual({ valid: false, reason: 'expired' });
    // Alargar el vencimiento en el usuario rompe la firma.
    const forged = `${DIRECT_CALL_MEDIAMTX_USER_PREFIX}${NOW / 1000 + 30}`;
    expect(
      check(VISITOR_PATH, 'publish', NOW, credential.password, forged),
    ).toEqual({ valid: false, reason: 'bad' });
    expect(
      check(
        VISITOR_PATH,
        'publish',
        NOW,
        credential.password,
        'vigilia-call-x',
      ),
    ).toEqual({ valid: false, reason: 'malformed' });
    // Otro secreto no la valida.
    expect(
      verifyDirectCallCredential(
        'otro-secreto',
        {
          user: credential.user,
          password: credential.password,
          path: VISITOR_PATH,
          action: 'publish',
        },
        NOW,
      ),
    ).toEqual({ valid: false, reason: 'bad' });
  });

  it('rechaza un vencimiento demasiado lejano (no se acepta una credencial "eterna")', () => {
    const far = Math.floor(NOW / 1000) + 3600;
    expect(
      verifyDirectCallCredential(
        AUTH_SECRET,
        {
          user: `${DIRECT_CALL_MEDIAMTX_USER_PREFIX}${far}`,
          password: 'x',
          path: VISITOR_PATH,
          action: 'publish',
        },
        NOW,
      ),
    ).toEqual({ valid: false, reason: 'expired' });
  });
});

describe('MediamtxAuthService — llamada directa', () => {
  const previousSecret = process.env.MEDIAMTX_AUTH_SECRET;
  let registry: DirectCallRegistry;
  let findOne: jest.Mock;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    process.env.MEDIAMTX_AUTH_SECRET = AUTH_SECRET;
    registry = new DirectCallRegistry();
    registry.claim(record(CALL_ID, 'ringing'));
    findOne = jest.fn(({ where }: { where: { mountPath?: string } }) =>
      Promise.resolve(
        where.mountPath === 'porton-a' ? { id: 'cam-a', active: true } : null,
      ),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (previousSecret === undefined) delete process.env.MEDIAMTX_AUTH_SECRET;
    else process.env.MEDIAMTX_AUTH_SECRET = previousSecret;
  });

  function service(): MediamtxAuthService {
    return new MediamtxAuthService(
      { findOne } as unknown as Repository<Camera>,
      registry,
    );
  }

  function callRequest(
    path: string,
    action: DirectCallMediamtxAction,
    overrides: Record<string, unknown> = {},
  ): Promise<MediamtxAuthDecision> {
    const credential = mintDirectCallCredential(AUTH_SECRET, path, action);
    return service().authorize({
      ip: '127.0.0.1',
      user: credential.user,
      password: credential.password,
      action,
      path,
      protocol: 'webrtc',
      id: null,
      query: '',
      ...overrides,
    });
  }

  it.each([
    [VISITOR_PATH, 'publish'],
    [VISITOR_PATH, 'read'],
    [RESIDENT_PATH, 'publish'],
    [RESIDENT_PATH, 'read'],
  ] as const)('llamada viva: %s %s -> 200', async (path, action) => {
    await expect(callRequest(path, action)).resolves.toEqual({
      allowed: true,
    });
  });

  it('también conectada; terminada u otra llamada -> 401 (call-not-live)', async () => {
    const live = registry.getByCallId(CALL_ID);
    if (live) live.phase = 'connected';
    await expect(callRequest(VISITOR_PATH, 'publish')).resolves.toEqual({
      allowed: true,
    });
    if (live) live.phase = 'ended';
    await expect(callRequest(VISITOR_PATH, 'publish')).resolves.toEqual({
      allowed: false,
      reason: 'call-not-live',
    });
    await expect(
      callRequest(directCallPath(OTHER_CALL_ID, 'visitor'), 'publish'),
    ).resolves.toEqual({ allowed: false, reason: 'call-not-live' });
  });

  it('lado equivocado: la credencial de publicar el lado visitante no publica el del residente', async () => {
    const credential = mintDirectCallCredential(
      AUTH_SECRET,
      VISITOR_PATH,
      'publish',
    );
    await expect(
      service().authorize({
        user: credential.user,
        password: credential.password,
        action: 'publish',
        path: RESIDENT_PATH,
        protocol: 'webrtc',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'bad-credentials' });
  });

  it('una credencial de lectura no sirve para publicar', async () => {
    const credential = mintDirectCallCredential(
      AUTH_SECRET,
      VISITOR_PATH,
      'read',
    );
    await expect(
      service().authorize({
        user: credential.user,
        password: credential.password,
        action: 'publish',
        path: VISITOR_PATH,
        protocol: 'webrtc',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'bad-credentials' });
  });

  it('credencial vencida -> 401', async () => {
    const credential = mintDirectCallCredential(
      AUTH_SECRET,
      VISITOR_PATH,
      'publish',
      Date.now() - (DIRECT_CALL_CREDENTIAL_TTL_SECONDS + 5) * 1000,
    );
    await expect(
      service().authorize({
        user: credential.user,
        password: credential.password,
        action: 'publish',
        path: VISITOR_PATH,
        protocol: 'webrtc',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'credential-expired' });
  });

  it.each([
    ['rtsp', { protocol: 'rtsp' }, 'protocol-not-allowed'],
    ['playback', { action: 'playback' }, 'action-not-allowed'],
    ['api', { action: 'api' }, 'action-not-allowed'],
  ] as const)('otra forma (%s) -> 401', async (_label, overrides, reason) => {
    await expect(
      callRequest(VISITOR_PATH, 'publish', overrides),
    ).resolves.toEqual({ allowed: false, reason });
  });

  it('una credencial válida para un path que no es de llamada -> 401 sin tocar la BD', async () => {
    await expect(callRequest('porton-a', 'read')).resolves.toEqual({
      allowed: false,
      reason: 'unknown-path',
    });
    expect(findOne).not.toHaveBeenCalled();
  });

  it('sin MEDIAMTX_AUTH_SECRET se niega todo', async () => {
    const credential = mintDirectCallCredential(
      AUTH_SECRET,
      VISITOR_PATH,
      'publish',
    );
    delete process.env.MEDIAMTX_AUTH_SECRET;
    await expect(
      service().authorize({
        user: credential.user,
        password: credential.password,
        action: 'publish',
        path: VISITOR_PATH,
        protocol: 'webrtc',
      }),
    ).resolves.toEqual({ allowed: false, reason: 'secret-not-configured' });
  });

  describe('cámaras intactas', () => {
    const backend = (path: string, action = 'read') =>
      service().authorize({
        user: MEDIAMTX_AUTH_USER,
        password: AUTH_SECRET,
        action,
        path,
        protocol: 'webrtc',
      });

    it('el Basic del backend sigue leyendo una cámara activa', async () => {
      await expect(backend('porton-a')).resolves.toEqual({ allowed: true });
    });

    it('el Basic del backend NO lee ni publica rutas de llamada (espacio reservado)', async () => {
      await expect(backend(VISITOR_PATH)).resolves.toEqual({
        allowed: false,
        reason: 'unknown-path',
      });
      await expect(backend(VISITOR_PATH, 'publish')).resolves.toEqual({
        allowed: false,
        reason: 'action-not-allowed',
      });
      expect(findOne).not.toHaveBeenCalled();
    });

    it('el Basic del backend sigue sin poder publicar en una cámara', async () => {
      await expect(backend('porton-a', 'publish')).resolves.toEqual({
        allowed: false,
        reason: 'action-not-allowed',
      });
    });
  });
});
