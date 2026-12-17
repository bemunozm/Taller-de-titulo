import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { AuditService } from '../../audit/audit.service';
import type { HubGateway } from '../../hub/hub.gateway';
import type { NotificationsGateway } from '../../notifications/notifications.gateway';
import {
  type ConciergeSession,
  SessionStatus,
} from '../entities/concierge-session.entity';
import {
  type LiveCall,
  LiveCallRegistry,
} from '../services/live-call.registry';
import { ResidentDecisionBus } from '../services/resident-decision.bus';
import type { ConciergeEventRouter } from '../virtual-access/concierge-event-router';
import type { VisitorGateway } from '../virtual-access/visitor.gateway';
import { DirectCallRegistry } from './direct-call.registry';
import type { DirectCallSignalingService } from './direct-call-signaling.service';
import {
  DIRECT_CALL_TAKEN_MESSAGE,
  DIRECT_CALL_VISITOR_GONE_MESSAGE,
  DirectCallService,
  type DirectCallStartInput,
} from './direct-call.service';
import {
  DIRECT_CALL_CONNECT_TIMEOUT_MS,
  DIRECT_CALL_MAX_DURATION_MS,
  DIRECT_CALL_RESIDENT_EVENT,
  type DirectCallVisitorEvent,
} from './direct-call.types';

const SESSION = 'concierge-session-1';
const ROW_ID = 'row-1';
const RESIDENT = 'resident-1';
const OTHER_RESIDENT = 'resident-2';
const HUB = 'kiosk-1';
const REQUEST_TTL_MS = 10 * 60_000;

interface FakeLiveCall {
  terminated: boolean;
  closeRequested: boolean;
  handedOff: boolean;
  closing: { isWrapping: () => boolean };
  target: { kind: 'hub'; hubId: string; organizationId: string };
  deviceKey: string;
  owner: { handOffToDirectCall: jest.Mock };
}

describe('DirectCallService', () => {
  let registry: DirectCallRegistry;
  let liveCall: FakeLiveCall | undefined;
  let liveCalls: {
    get: jest.Mock;
    holdForDirectCall: jest.Mock;
    releaseDirectCallHold: jest.Mock;
  };
  let signaling: { negotiate: jest.Mock; closeResource: jest.Mock };
  let sendVoiceEvent: jest.Mock;
  let sendToUser: jest.Mock;
  let auditLog: jest.Mock;
  let update: jest.Mock;
  let bus: ResidentDecisionBus;
  let revoke: (hubId: string) => void;
  let closeSession: jest.Mock;
  let service: DirectCallService;

  function newLiveCall(): FakeLiveCall {
    return {
      terminated: false,
      closeRequested: false,
      handedOff: false,
      closing: { isWrapping: () => false },
      target: { kind: 'hub', hubId: HUB, organizationId: 'org-1' },
      deviceKey: HUB,
      owner: {
        handOffToDirectCall: jest.fn((call: FakeLiveCall) => {
          call.handedOff = true;
          return true;
        }),
      },
    };
  }

  function input(
    overrides: Partial<DirectCallStartInput> = {},
  ): DirectCallStartInput {
    return {
      conciergeSessionId: SESSION,
      sessionRowId: ROW_ID,
      organizationId: 'org-1',
      residentUserId: RESIDENT,
      notifiedResidentIds: [RESIDENT, OTHER_RESIDENT],
      alreadyStarted: false,
      requestExpiresAt: new Date(Date.now() + REQUEST_TTL_MS),
      closeSession,
      ...overrides,
    };
  }

  function visitorEvents(): DirectCallVisitorEvent[] {
    return (sendVoiceEvent.mock.calls as unknown[][]).map(
      (call) => call[1] as DirectCallVisitorEvent,
    );
  }

  async function startCall(): Promise<string> {
    const response = await service.start(input());
    return response.callId;
  }

  async function connect(callId: string): Promise<void> {
    await service.negotiate(
      SESSION,
      callId,
      { side: 'visitor' },
      'whip',
      'v=0',
    );
    await service.negotiate(
      SESSION,
      callId,
      { side: 'resident', userId: RESIDENT },
      'whip',
      'v=0',
    );
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    registry = new DirectCallRegistry();
    liveCall = newLiveCall();
    liveCalls = {
      get: jest.fn(() => liveCall),
      holdForDirectCall: jest.fn(),
      releaseDirectCallHold: jest.fn(),
    };
    let resource = 0;
    signaling = {
      negotiate: jest.fn((callId: string, side: string, kind: string) =>
        Promise.resolve({
          answer: 'v=0 answer',
          resource: `/call/${callId}/${side}/${kind}/0000000${(resource += 1)}-0000-4000-8000-000000000000`,
        }),
      ),
      closeResource: jest.fn().mockResolvedValue(undefined),
    };
    sendVoiceEvent = jest.fn().mockReturnValue(true);
    sendToUser = jest.fn();
    auditLog = jest.fn().mockResolvedValue({});
    update = jest.fn().mockResolvedValue({ affected: 1 });
    bus = new ResidentDecisionBus();
    closeSession = jest.fn().mockResolvedValue(undefined);
    const revocationGateway = {
      onHubRevoked: jest.fn((listener: (hubId: string) => void) => {
        revoke = listener;
        return jest.fn();
      }),
    };
    service = new DirectCallService(
      registry,
      liveCalls as unknown as LiveCallRegistry,
      signaling as unknown as DirectCallSignalingService,
      { sendVoiceEvent } as unknown as ConciergeEventRouter,
      { sendToUser } as unknown as NotificationsGateway,
      { log: auditLog } as unknown as AuditService,
      bus,
      revocationGateway as unknown as HubGateway,
      { onHubRevoked: jest.fn(() => jest.fn()) } as unknown as VisitorGateway,
      { update } as unknown as Repository<ConciergeSession>,
    );
    service.onModuleInit();
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('tomar la llamada', () => {
    it('ringing: claim en BD condicionado, traspaso de Sofía, cupo del dispositivo retenido, eventos y auditoría', async () => {
      const response = await service.start(input());

      expect(response).toEqual({
        sessionId: SESSION,
        callId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        side: 'resident',
        phase: 'ringing',
        connectTimeoutMs: DIRECT_CALL_CONNECT_TIMEOUT_MS,
        maxDurationMs: DIRECT_CALL_MAX_DURATION_MS,
      });
      expect(update).toHaveBeenCalledWith(
        { id: ROW_ID, directCallStartedAt: expect.anything() as unknown },
        {
          directCallStartedAt: expect.any(Date) as Date,
          directCallAnsweredByUserId: RESIDENT,
        },
      );
      expect(liveCall?.owner.handOffToDirectCall).toHaveBeenCalledTimes(1);
      expect(liveCalls.holdForDirectCall).toHaveBeenCalledWith(HUB, SESSION);
      expect(visitorEvents()).toEqual([
        {
          type: 'direct_call',
          sessionId: SESSION,
          phase: 'ringing',
          callId: response.callId,
          connectTimeoutMs: DIRECT_CALL_CONNECT_TIMEOUT_MS,
          maxDurationMs: DIRECT_CALL_MAX_DURATION_MS,
        },
      ]);
      expect(sendToUser).toHaveBeenCalledWith(
        RESIDENT,
        DIRECT_CALL_RESIDENT_EVENT,
        expect.objectContaining({ phase: 'ringing', answeredByYou: true }),
      );
      expect(sendToUser).toHaveBeenCalledWith(
        OTHER_RESIDENT,
        DIRECT_CALL_RESIDENT_EVENT,
        expect.objectContaining({ phase: 'ringing', answeredByYou: false }),
      );
      await jest.advanceTimersByTimeAsync(0);
      const [[audit]] = auditLog.mock.calls as Array<
        [{ userId: string; newValue: Record<string, unknown> }]
      >;
      expect(audit.userId).toBe(RESIDENT);
      expect(audit.newValue).toMatchObject({
        directCall: 'started',
        answeredByUserId: RESIDENT,
      });
      expect(JSON.stringify(audit)).not.toMatch(/v=0|sdp|password/i);
    });

    it('claim atómico: dos residentes a la vez -> el primero gana y el otro recibe 409 sin tocar la BD', async () => {
      const [first, second] = await Promise.allSettled([
        service.start(input()),
        service.start(input({ residentUserId: OTHER_RESIDENT })),
      ]);
      expect(first.status).toBe('fulfilled');
      expect(second.status).toBe('rejected');
      if (second.status === 'rejected') {
        expect(second.reason).toBeInstanceOf(ConflictException);
        expect((second.reason as ConflictException).message).toBe(
          DIRECT_CALL_TAKEN_MESSAGE,
        );
      }
      expect(update).toHaveBeenCalledTimes(1);
      expect(liveCall?.owner.handOffToDirectCall).toHaveBeenCalledTimes(1);
    });

    it('una sola llamada directa por sesión: ni tras terminar la primera', async () => {
      await startCall();
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      liveCall = newLiveCall();
      await expect(service.start(input())).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('la BD ya la tenía tomada (otro proceso o reinicio) -> 409 y se libera el claim en memoria', async () => {
      update.mockResolvedValueOnce({ affected: 0 });
      await expect(service.start(input())).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(registry.hasSession(SESSION)).toBe(false);
      expect(liveCall?.owner.handOffToDirectCall).not.toHaveBeenCalled();
    });

    it('alreadyStarted (directCallStartedAt) -> 409 sin tocar nada', async () => {
      await expect(
        service.start(input({ alreadyStarted: true })),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(update).not.toHaveBeenCalled();
    });

    it.each([
      ['sin llamada de voz', () => (liveCall = undefined)],
      ['voz terminada', () => liveCall && (liveCall.terminated = true)],
      ['voz cerrándose', () => liveCall && (liveCall.closeRequested = true)],
      [
        'Sofía despidiéndose',
        () => liveCall && (liveCall.closing = { isWrapping: () => true }),
      ],
    ])('%s -> 409 "la visita ya no está"', async (_label, arrange) => {
      arrange();
      await expect(service.start(input())).rejects.toThrow(
        DIRECT_CALL_VISITOR_GONE_MESSAGE,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('la voz se fue mientras se confirmaba el claim: 409 y la llamada queda terminada (voice_gone)', async () => {
      update.mockImplementationOnce(() => {
        if (liveCall) liveCall.terminated = true;
        return Promise.resolve({ affected: 1 });
      });
      await expect(service.start(input())).rejects.toThrow(
        DIRECT_CALL_VISITOR_GONE_MESSAGE,
      );
      expect(registry.hasSession(SESSION)).toBe(false);
      expect(liveCalls.releaseDirectCallHold).toHaveBeenCalledWith(
        HUB,
        SESSION,
      );
      expect(closeSession).not.toHaveBeenCalled();
    });

    it('el residente decide mientras se confirmaba el claim: 409, Sofía conserva la llamada y no se cierra la sesión', async () => {
      update.mockImplementationOnce(() => {
        bus.publish({ sessionId: SESSION, outcome: 'admitted' });
        return Promise.resolve({ affected: 1 });
      });
      await expect(service.start(input())).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(liveCall?.owner.handOffToDirectCall).not.toHaveBeenCalled();
      expect(liveCalls.holdForDirectCall).not.toHaveBeenCalled();
      expect(closeSession).not.toHaveBeenCalled();
      expect(registry.hasSession(SESSION)).toBe(false);
    });

    it('canTalk: solo con voz viva traspasable y sin llamada directa previa', async () => {
      expect(service.canTalk(SESSION, false)).toBe(true);
      expect(service.canTalk(SESSION, true)).toBe(false);
      liveCall = undefined;
      expect(service.canTalk(SESSION, false)).toBe(false);
      liveCall = newLiveCall();
      await startCall();
      expect(service.canTalk(SESSION, false)).toBe(false);
    });
  });

  describe('señalización y conexión', () => {
    it('connected cuando AMBOS lados publicaron; antes sigue ringing', async () => {
      const callId = await startCall();
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whip',
        'v=0',
      );
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whep',
        'v=0',
      );
      expect(registry.get(SESSION)?.phase).toBe('ringing');

      await service.negotiate(
        SESSION,
        callId,
        { side: 'resident', userId: RESIDENT },
        'whip',
        'v=0',
      );
      expect(registry.get(SESSION)?.phase).toBe('connected');
      expect(visitorEvents().at(-1)).toEqual({
        type: 'direct_call',
        sessionId: SESSION,
        phase: 'connected',
        callId,
        maxDurationMs: DIRECT_CALL_MAX_DURATION_MS,
      });
      expect(signaling.negotiate).toHaveBeenCalledWith(
        callId,
        'visitor',
        'whep',
        'v=0',
      );
    });

    it('callId ajeno -> 404; residente que no tomó la llamada -> 403', async () => {
      const callId = await startCall();
      await expect(
        service.negotiate(
          SESSION,
          '00000000-0000-4000-8000-000000000000',
          { side: 'visitor' },
          'whip',
          'v=0',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.negotiate(
          SESSION,
          callId,
          { side: 'resident', userId: OTHER_RESIDENT },
          'whip',
          'v=0',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(signaling.negotiate).not.toHaveBeenCalled();
    });

    it('llamada terminada -> 409 sin negociar', async () => {
      const callId = await startCall();
      service.hangUp(SESSION, { side: 'visitor' });
      await expect(
        service.negotiate(SESSION, callId, { side: 'visitor' }, 'whip', 'v=0'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(signaling.negotiate).not.toHaveBeenCalled();
    });

    it('un reintento del mismo lado cierra la sesión anterior en MediaMTX', async () => {
      const callId = await startCall();
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whep',
        'v=0',
      );
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whep',
        'v=0',
      );
      expect(signaling.closeResource).toHaveBeenCalledTimes(1);
    });

    it('si termina mientras se negociaba, cierra lo recién abierto y responde 409', async () => {
      const callId = await startCall();
      signaling.negotiate.mockImplementationOnce(() => {
        service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
        return Promise.resolve({
          answer: 'x',
          resource: `/call/${callId}/visitor/whip/00000009-0000-4000-8000-000000000000`,
        });
      });
      await expect(
        service.negotiate(SESSION, callId, { side: 'visitor' }, 'whip', 'v=0'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(signaling.closeResource).toHaveBeenCalledWith(
        `/call/${callId}/visitor/whip/00000009-0000-4000-8000-000000000000`,
      );
    });
  });

  describe('topes', () => {
    it('30 s para conectar: vence -> ended connect_timeout, la solicitud sigue pendiente', async () => {
      await startCall();
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_CONNECT_TIMEOUT_MS - 1);
      expect(registry.get(SESSION)?.phase).toBe('ringing');
      await jest.advanceTimersByTimeAsync(1);
      expect(registry.get(SESSION)?.phase).toBe('ended');
      expect(visitorEvents().at(-1)).toMatchObject({
        phase: 'ended',
        cause: 'connect_timeout',
        requestPending: true,
      });
      expect(closeSession).not.toHaveBeenCalled();
    });

    it('3 min de llamada conectada: vence -> ended max_duration y cierra las sesiones de MediaMTX', async () => {
      const callId = await startCall();
      await connect(callId);
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_CONNECT_TIMEOUT_MS + 1);
      expect(registry.get(SESSION)?.phase).toBe('connected');
      await jest.advanceTimersByTimeAsync(
        DIRECT_CALL_MAX_DURATION_MS - DIRECT_CALL_CONNECT_TIMEOUT_MS,
      );
      expect(registry.get(SESSION)?.phase).toBe('ended');
      expect(registry.get(SESSION)?.endCause).toBe('max_duration');
      expect(signaling.closeResource).toHaveBeenCalledTimes(2);
      expect(liveCalls.releaseDirectCallHold).toHaveBeenCalledWith(
        HUB,
        SESSION,
      );
    });
  });

  describe('fin y decisión', () => {
    it('cortan sin decidir: pendiente hasta que vence la solicitud; ahí la sesión se cierra como TIMEOUT', async () => {
      await startCall();
      expect(service.hangUp(SESSION, { side: 'visitor' })).toEqual({
        ended: true,
      });
      expect(visitorEvents().at(-1)).toMatchObject({
        phase: 'ended',
        cause: 'visitor_hangup',
        requestPending: true,
      });
      expect(sendToUser).toHaveBeenCalledWith(
        RESIDENT,
        DIRECT_CALL_RESIDENT_EVENT,
        expect.objectContaining({ phase: 'ended', cause: 'visitor_hangup' }),
      );
      expect(update).toHaveBeenCalledWith(
        { sessionId: SESSION, directCallEndedAt: expect.anything() as unknown },
        { directCallEndedAt: expect.any(Date) as Date },
      );
      await jest.advanceTimersByTimeAsync(REQUEST_TTL_MS - 1);
      expect(closeSession).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.TIMEOUT);
      expect(registry.hasSession(SESSION)).toBe(false);
    });

    it('colgar es idempotente', async () => {
      await startCall();
      expect(service.hangUp(SESSION, { side: 'visitor' })).toEqual({
        ended: true,
      });
      expect(
        service.hangUp(SESSION, { side: 'resident', userId: RESIDENT }),
      ).toEqual({ ended: false });
    });

    it('otro residente no puede colgar la llamada ajena (403); sin llamada -> 404', async () => {
      expect(() => service.hangUp(SESSION, { side: 'visitor' })).toThrow(
        NotFoundException,
      );
      await startCall();
      expect(() =>
        service.hangUp(SESSION, { side: 'resident', userId: OTHER_RESIDENT }),
      ).toThrow(ForbiddenException);
      expect(registry.get(SESSION)?.phase).toBe('ringing');
    });

    it('decisión durante la llamada: se cierra sola (decided) y se cierra la sesión UNA vez', async () => {
      const callId = await startCall();
      await connect(callId);
      bus.publish({
        sessionId: SESSION,
        outcome: 'admitted',
        access: 'pedestrian',
      });
      await jest.advanceTimersByTimeAsync(0);
      expect(registry.hasSession(SESSION)).toBe(false);
      expect(visitorEvents().at(-1)).toMatchObject({
        phase: 'ended',
        cause: 'decided',
        requestPending: false,
      });
      expect(closeSession).toHaveBeenCalledTimes(1);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.COMPLETED);
      // Una segunda decisión (no debería haberla) no repite nada.
      bus.publish({ sessionId: SESSION, outcome: 'denied' });
      expect(closeSession).toHaveBeenCalledTimes(1);
    });

    it('decisión DESPUÉS de cortar sin decidir: cierra la sesión y cancela el vencimiento', async () => {
      await startCall();
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      bus.publish({ sessionId: SESSION, outcome: 'denied' });
      await jest.advanceTimersByTimeAsync(0);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.COMPLETED);
      await jest.advanceTimersByTimeAsync(REQUEST_TTL_MS + 1);
      expect(closeSession).toHaveBeenCalledTimes(1);
    });

    it('la decisión de OTRA sesión no toca esta llamada', async () => {
      await startCall();
      bus.publish({ sessionId: 'otra', outcome: 'admitted' });
      expect(registry.get(SESSION)?.phase).toBe('ringing');
    });

    it('la visita abandona la sesión: termina la llamada y cierra la sesión con el estado pedido', async () => {
      await startCall();
      await service.abandon(SESSION, SessionStatus.CANCELLED);
      expect(visitorEvents().at(-1)).toMatchObject({
        phase: 'ended',
        cause: 'visitor_left',
        requestPending: false,
      });
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.CANCELLED);
      expect(closeSession).toHaveBeenCalledTimes(1);
    });

    it('revocar el kiosko corta la llamada y cancela la sesión', async () => {
      await startCall();
      revoke(HUB);
      await jest.advanceTimersByTimeAsync(0);
      expect(registry.hasSession(SESSION)).toBe(false);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.CANCELLED);
    });

    it('la auditoría de fin lleva causa, duración y si se decidió; nunca SDP ni credenciales', async () => {
      const callId = await startCall();
      await connect(callId);
      jest.advanceTimersByTime(5000);
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      await jest.advanceTimersByTimeAsync(0);
      const ended = (
        auditLog.mock.calls as Array<[{ newValue: Record<string, unknown> }]>
      )
        .map(([entry]) => entry.newValue)
        .find((value) => value.directCall === 'ended');
      expect(ended).toMatchObject({
        cause: 'resident_hangup',
        connected: true,
        durationSeconds: 5,
        decided: false,
        answeredByUserId: RESIDENT,
      });
      expect(JSON.stringify(auditLog.mock.calls)).not.toMatch(
        /v=0|whip\/|whep\/|password/,
      );
    });
  });
});

/** Device slot hold of the real voice registry (no second voice call during a direct call). */
describe('LiveCallRegistry — cupo retenido por la llamada directa', () => {
  it('reserveDevice / reserveVisitor fallan mientras la llamada directa retiene el dispositivo', () => {
    const noop = { onHubRevoked: () => () => undefined };
    const registry = new LiveCallRegistry(
      new ResidentDecisionBus(),
      noop as unknown as HubGateway,
      noop as unknown as VisitorGateway,
    );
    registry.holdForDirectCall(HUB, SESSION);
    expect(registry.reserveDevice(HUB)).toBe(false);
    registry.holdForDirectCall(`${HUB}:visitor-1`, 'otra');
    expect(registry.reserveVisitor(HUB, 'visitor-1')).toBe('device-busy');
    // Solo la retención de ESA llamada se libera.
    registry.releaseDirectCallHold(HUB, 'otra');
    expect(registry.reserveDevice(HUB)).toBe(false);
    registry.releaseDirectCallHold(HUB, SESSION);
    expect(registry.reserveDevice(HUB)).toBe(true);
  });

  it('tipo: LiveCall declara handedOff', () => {
    const call: Pick<LiveCall, 'handedOff'> = { handedOff: false };
    expect(call.handedOff).toBe(false);
  });
});
