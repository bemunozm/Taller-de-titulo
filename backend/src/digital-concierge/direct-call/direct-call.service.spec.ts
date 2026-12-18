import {
  BadGatewayException,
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
import type { ModuleRef } from '@nestjs/core';
import {
  DIRECT_CALL_ALREADY_YOURS_MESSAGE,
  DIRECT_CALL_ERROR_CODES,
  DIRECT_CALL_TAKEN_MESSAGE,
  DIRECT_CALL_VISITOR_GONE_MESSAGE,
} from './direct-call.dto';
import {
  DIRECT_CALL_SHUTDOWN_TIMEOUT_MS,
  DirectCallService,
  type DirectCallStartInput,
} from './direct-call.service';
import {
  DIRECT_CALL_CONNECT_TIMEOUT_MS,
  DIRECT_CALL_MAX_DURATION_MS,
  DIRECT_CALL_PENDING_DECISION_MS,
  DIRECT_CALL_RESIDENT_EVENT,
  type DirectCallVisitorEvent,
} from './direct-call.types';

/** The error `fn` throws (`undefined` if it does not throw). */
function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

/** `code` of a direct-call 409 body. */
function conflictCode(error: unknown): unknown {
  if (!(error instanceof ConflictException)) return undefined;
  const body = error.getResponse();
  return typeof body === 'object' && body !== null && 'code' in body
    ? body.code
    : undefined;
}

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
  let signaling: {
    negotiate: jest.Mock;
    closeResource: jest.Mock;
    closeCameraResource: jest.Mock;
  };
  let sendVoiceEvent: jest.Mock;
  let sendToUser: jest.Mock;
  let auditLog: jest.Mock;
  let update: jest.Mock;
  let bus: ResidentDecisionBus;
  let revoke: (hubId: string) => void;
  let closeSession: jest.Mock;
  let isRequestStillWaiting: jest.Mock;
  let moduleRef: { resolve: jest.Mock };
  let cancelOrphans: jest.Mock;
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
      answeredByUserId: null,
      requestExpiresAt: new Date(Date.now() + REQUEST_TTL_MS),
      closeSession,
      isRequestStillWaiting,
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
      closeCameraResource: jest.fn().mockResolvedValue(undefined),
    };
    sendVoiceEvent = jest.fn().mockReturnValue(true);
    sendToUser = jest.fn();
    auditLog = jest.fn().mockResolvedValue({});
    update = jest.fn().mockResolvedValue({ affected: 1 });
    bus = new ResidentDecisionBus();
    closeSession = jest.fn().mockResolvedValue(undefined);
    isRequestStillWaiting = jest.fn().mockResolvedValue(true);
    cancelOrphans = jest.fn().mockResolvedValue(0);
    moduleRef = {
      resolve: jest.fn().mockResolvedValue({
        cancelOrphanedDirectCallSessions: cancelOrphans,
      }),
    };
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
      moduleRef as unknown as ModuleRef,
    );
    service.onModuleInit();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('cámaras de la entrada (solo el residente que contestó, solo mientras dura)', () => {
    const ACCESS = {
      id: '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b',
      name: 'Acceso',
    };
    const EXTERIOR = {
      id: '7a2d3c4b-5e6f-4a71-8b8c-0d1e2f3a4b5c',
      name: 'Exterior',
    };
    const OUTSIDE_LIST = '8b3e4d5c-6f7a-4b82-9c9d-1e2f3a4b5c6d';
    const RES_1 = '/acceso__sub/whep/11111111-1111-4111-8111-111111111111';
    const RES_2 = '/exterior__sub/whep/22222222-2222-4222-8222-222222222222';
    const answerer = { side: 'resident', userId: RESIDENT } as const;

    async function startWithCameras(): Promise<string> {
      const response = await service.start(
        input({ entranceCameras: [ACCESS, EXTERIOR], hubId: HUB }),
      );
      expect(response.entranceCameras).toEqual([ACCESS, EXTERIOR]);
      return response.callId;
    }

    it('el residente que contestó ve una cámara de la lista solo con la llamada conectada', async () => {
      const callId = await startWithCameras();
      await connect(callId);
      expect(
        service.authorizeEntranceCamera(SESSION, callId, answerer, EXTERIOR.id),
      ).toEqual({ camera: EXTERIOR, organizationId: 'org-1', hubId: HUB });
    });

    it('sonando (nadie o solo un lado publicó su audio) -> 409 peer_not_ready, el cliente reintenta', async () => {
      const callId = await startWithCameras();
      const attempt = (): unknown =>
        service.authorizeEntranceCamera(SESSION, callId, answerer, ACCESS.id);
      expect(conflictCode(catchError(attempt))).toBe(
        DIRECT_CALL_ERROR_CODES.PEER_NOT_READY,
      );
      // Only the resident published: the visitor's side is not up yet.
      await service.negotiate(SESSION, callId, answerer, 'whip', 'v=0');
      expect(registry.get(SESSION)?.published).toEqual({
        visitor: false,
        resident: true,
      });
      expect(conflictCode(catchError(attempt))).toBe(
        DIRECT_CALL_ERROR_CODES.PEER_NOT_READY,
      );
    });

    it('solo la visita publicó (el residente aún no se oye) -> 409 peer_not_ready', async () => {
      const callId = await startWithCameras();
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whip',
        'v=0',
      );
      expect(
        conflictCode(
          catchError(() =>
            service.authorizeEntranceCamera(
              SESSION,
              callId,
              answerer,
              ACCESS.id,
            ),
          ),
        ),
      ).toBe(DIRECT_CALL_ERROR_CODES.PEER_NOT_READY);
    });

    it('sin kiosco conocido la concesión lleva hubId null (la revalidación la niega)', async () => {
      const response = await service.start(
        input({ entranceCameras: [ACCESS] }),
      );
      await connect(response.callId);
      expect(
        service.authorizeEntranceCamera(
          SESSION,
          response.callId,
          answerer,
          ACCESS.id,
        ),
      ).toEqual({ camera: ACCESS, organizationId: 'org-1', hubId: null });
    });

    it('el aviso a la visita: entranceCamerasVisible en ringing y connected, sin ids ni nombres', async () => {
      const callId = await startWithCameras();
      await connect(callId);
      const events = visitorEvents().filter(
        (event) => event.phase === 'ringing' || event.phase === 'connected',
      );
      expect(events.map((event) => event.phase)).toEqual([
        'ringing',
        'connected',
      ]);
      for (const event of events) {
        expect(event).toMatchObject({ entranceCamerasVisible: true });
        const serialized = JSON.stringify(event);
        expect(serialized).not.toContain(ACCESS.id);
        expect(serialized).not.toContain(ACCESS.name);
        expect(serialized).not.toContain(EXTERIOR.name);
      }
    });

    it('otro residente (aunque fue notificado) -> 403', async () => {
      const callId = await startWithCameras();
      expect(() =>
        service.authorizeEntranceCamera(
          SESSION,
          callId,
          { side: 'resident', userId: OTHER_RESIDENT },
          ACCESS.id,
        ),
      ).toThrow(ForbiddenException);
    });

    it('la visita (kiosco o celular) nunca ve las cámaras -> 403', async () => {
      const callId = await startWithCameras();
      expect(() =>
        service.authorizeEntranceCamera(
          SESSION,
          callId,
          { side: 'visitor' },
          ACCESS.id,
        ),
      ).toThrow(ForbiddenException);
    });

    it('una cámara fuera de la lista de la entrada -> 403', async () => {
      const callId = await startWithCameras();
      expect(() =>
        service.authorizeEntranceCamera(
          SESSION,
          callId,
          answerer,
          OUTSIDE_LIST,
        ),
      ).toThrow(ForbiddenException);
    });

    it('sin cámaras configuradas no se ve ninguna', async () => {
      const callId = await startCall();
      expect(() =>
        service.authorizeEntranceCamera(SESSION, callId, answerer, ACCESS.id),
      ).toThrow(ForbiddenException);
    });

    it('otra sesión o callId ajeno (otra casa, otra llamada) -> 404', async () => {
      const callId = await startWithCameras();
      expect(() =>
        service.authorizeEntranceCamera(
          'otra-sesion',
          callId,
          answerer,
          ACCESS.id,
        ),
      ).toThrow(NotFoundException);
      expect(() =>
        service.authorizeEntranceCamera(
          SESSION,
          '00000000-0000-4000-8000-000000000000',
          answerer,
          ACCESS.id,
        ),
      ).toThrow(NotFoundException);
    });

    it('llamada terminada -> 409 y no se acuñan sesiones nuevas', async () => {
      const callId = await startWithCameras();
      service.hangUp(SESSION, answerer);
      expect(() =>
        service.authorizeEntranceCamera(SESSION, callId, answerer, ACCESS.id),
      ).toThrow(ConflictException);
    });

    it('cambiar de cámara cierra la sesión anterior en MediaMTX; al terminar se cierra la vigente', async () => {
      const callId = await startWithCameras();
      service.attachEntranceCamera(SESSION, callId, ACCESS, RES_1);
      expect(signaling.closeCameraResource).not.toHaveBeenCalled();
      service.attachEntranceCamera(SESSION, callId, EXTERIOR, RES_2);
      expect(signaling.closeCameraResource).toHaveBeenCalledWith(RES_1);
      signaling.closeCameraResource.mockClear();
      service.hangUp(SESSION, answerer);
      expect(signaling.closeCameraResource).toHaveBeenCalledWith(RES_2);
    });

    it('la decisión durante la llamada también cierra el video', async () => {
      const callId = await startWithCameras();
      service.attachEntranceCamera(SESSION, callId, ACCESS, RES_1);
      bus.publish({ sessionId: SESSION, outcome: 'admitted' });
      expect(signaling.closeCameraResource).toHaveBeenCalledWith(RES_1);
    });

    it('fail-closed: sin sesión de MediaMTX cerrable -> 502, se cierra la cámara anterior y no se audita', async () => {
      const callId = await startWithCameras();
      service.attachEntranceCamera(SESSION, callId, ACCESS, RES_1);
      auditLog.mockClear();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      expect(() =>
        service.attachEntranceCamera(SESSION, callId, EXTERIOR, null),
      ).toThrow(BadGatewayException);
      expect(signaling.closeCameraResource).toHaveBeenCalledWith(RES_1);
      expect(registry.get(SESSION)?.cameraResource).toBeNull();
      await Promise.resolve();
      expect(auditLog).not.toHaveBeenCalled();
      expect(
        warn.mock.calls.map((call) => String(call[0])).join('\n'),
      ).not.toMatch(/whep\//);
      signaling.closeCameraResource.mockClear();
      service.hangUp(SESSION, answerer);
      expect(signaling.closeCameraResource).not.toHaveBeenCalled();
    });

    it('si la llamada terminó mientras se negociaba: se cierra lo recién abierto y 409', async () => {
      const callId = await startWithCameras();
      service.hangUp(SESSION, answerer);
      expect(() =>
        service.attachEntranceCamera(SESSION, callId, ACCESS, RES_1),
      ).toThrow(ConflictException);
      expect(signaling.closeCameraResource).toHaveBeenCalledWith(RES_1);
    });

    it('audita quién vio qué cámara de qué sesión (sin SDP ni credenciales)', async () => {
      const callId = await startWithCameras();
      auditLog.mockClear();
      service.attachEntranceCamera(SESSION, callId, ACCESS, RES_1);
      await Promise.resolve();
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'STREAMS',
          action: 'READ',
          userId: RESIDENT,
          organizationId: 'org-1',
          entityType: 'Stream',
          entityId: ACCESS.id,
          newValue: {
            via: 'direct-call',
            conciergeSessionId: SESSION,
            callId,
            cameraId: ACCESS.id,
          },
        }),
      );
      expect(JSON.stringify(auditLog.mock.calls)).not.toContain('whep/');
    });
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
        entranceCameras: [],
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
          entranceCamerasVisible: false,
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

    it('409 con code estable: direct_call_taken / visitor_gone', async () => {
      liveCall = undefined;
      const gone = await service
        .start(input())
        .catch((error: unknown) => error);
      expect(conflictCode(gone)).toBe(DIRECT_CALL_ERROR_CODES.VISITOR_GONE);
      liveCall = newLiveCall();
      await startCall();
      const taken = await service
        .start(input({ residentUserId: OTHER_RESIDENT }))
        .catch((error: unknown) => error);
      expect(conflictCode(taken)).toBe(
        DIRECT_CALL_ERROR_CODES.DIRECT_CALL_TAKEN,
      );
      expect((taken as ConflictException).message).toBe(
        DIRECT_CALL_TAKEN_MESSAGE,
      );
    });

    it('el MISMO residente que ya habló vuelve a tocar Hablar: direct_call_taken sin decir "otro residente"', async () => {
      await startCall();
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      const again = await service
        .start(input())
        .catch((error: unknown) => error);
      expect(conflictCode(again)).toBe(
        DIRECT_CALL_ERROR_CODES.DIRECT_CALL_TAKEN,
      );
      expect((again as ConflictException).message).toBe(
        DIRECT_CALL_ALREADY_YOURS_MESSAGE,
      );
      // Tras un reinicio solo queda la BD (directCallAnsweredByUserId).
      registry.forget(SESSION);
      const fromDb = await service
        .start(input({ alreadyStarted: true, answeredByUserId: RESIDENT }))
        .catch((error: unknown) => error);
      expect((fromDb as ConflictException).message).toBe(
        DIRECT_CALL_ALREADY_YOURS_MESSAGE,
      );
      const otherFromDb = await service
        .start(
          input({
            alreadyStarted: true,
            answeredByUserId: OTHER_RESIDENT,
          }),
        )
        .catch((error: unknown) => error);
      expect((otherFromDb as ConflictException).message).toBe(
        DIRECT_CALL_TAKEN_MESSAGE,
      );
    });

    it('revisión F: la solicitud se decidió entre la autorización y el claim -> 409 request_not_waiting, claim liberado y sin traspaso', async () => {
      isRequestStillWaiting.mockResolvedValueOnce(false);
      const error = await service
        .start(input())
        .catch((caught: unknown) => caught);
      expect(conflictCode(error)).toBe(
        DIRECT_CALL_ERROR_CODES.REQUEST_NOT_WAITING,
      );
      expect(isRequestStillWaiting).toHaveBeenCalledTimes(1);
      expect(liveCall?.owner.handOffToDirectCall).not.toHaveBeenCalled();
      expect(liveCalls.holdForDirectCall).not.toHaveBeenCalled();
      expect(registry.hasSession(SESSION)).toBe(false);
      expect(visitorEvents()).toEqual([]);
      expect(sendToUser).not.toHaveBeenCalled();
      expect(closeSession).not.toHaveBeenCalled();
      // El claim en BD se devuelve (solo si sigue siendo el de este residente).
      expect(update).toHaveBeenLastCalledWith(
        {
          id: ROW_ID,
          directCallAnsweredByUserId: RESIDENT,
          directCallEndedAt: expect.anything() as unknown,
        },
        { directCallStartedAt: null, directCallAnsweredByUserId: null },
      );
    });

    it('revisión F: si la relectura falla, se libera el claim y se propaga el error', async () => {
      isRequestStillWaiting.mockRejectedValueOnce(new Error('db down'));
      await expect(service.start(input())).rejects.toThrow('db down');
      expect(registry.hasSession(SESSION)).toBe(false);
      expect(liveCall?.owner.handOffToDirectCall).not.toHaveBeenCalled();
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
        entranceCamerasVisible: false,
      });
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whep',
        'v=0',
      );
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

    it('WHEP antes de que publiquen el otro lado y el propio -> 409 peer_not_ready sin tocar MediaMTX', async () => {
      const callId = await startCall();
      // Nadie publicó: el residente no escucha.
      const early = await service
        .negotiate(
          SESSION,
          callId,
          { side: 'resident', userId: RESIDENT },
          'whep',
          'v=0',
        )
        .catch((error: unknown) => error);
      expect(conflictCode(early)).toBe(DIRECT_CALL_ERROR_CODES.PEER_NOT_READY);
      // La visita publicó, pero el residente aún no: tampoco puede escuchar.
      await service.negotiate(
        SESSION,
        callId,
        { side: 'visitor' },
        'whip',
        'v=0',
      );
      const ownNotPublished = await service
        .negotiate(
          SESSION,
          callId,
          { side: 'resident', userId: RESIDENT },
          'whep',
          'v=0',
        )
        .catch((error: unknown) => error);
      expect(conflictCode(ownNotPublished)).toBe(
        DIRECT_CALL_ERROR_CODES.PEER_NOT_READY,
      );
      expect(signaling.negotiate).not.toHaveBeenCalledWith(
        callId,
        'resident',
        'whep',
        'v=0',
      );
      // Con ambos publicados, sí.
      await service.negotiate(
        SESSION,
        callId,
        { side: 'resident', userId: RESIDENT },
        'whip',
        'v=0',
      );
      await expect(
        service.negotiate(
          SESSION,
          callId,
          { side: 'resident', userId: RESIDENT },
          'whep',
          'v=0',
        ),
      ).resolves.toEqual({ answer: 'v=0 answer' });
    });

    it('un reintento del mismo lado cierra la sesión anterior en MediaMTX', async () => {
      const callId = await startCall();
      await connect(callId);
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
    it('cortan sin decidir: pendiente SOLO 2 min desde el fin de la llamada; ahí la sesión se cierra como TIMEOUT', async () => {
      await startCall();
      expect(service.hangUp(SESSION, { side: 'visitor' })).toEqual({
        ended: true,
      });
      expect(visitorEvents().at(-1)).toMatchObject({
        phase: 'ended',
        cause: 'visitor_hangup',
        requestPending: true,
        pendingDecisionMs: DIRECT_CALL_PENDING_DECISION_MS,
      });
      expect(sendToUser).toHaveBeenCalledWith(
        RESIDENT,
        DIRECT_CALL_RESIDENT_EVENT,
        expect.objectContaining({
          phase: 'ended',
          cause: 'visitor_hangup',
          pendingDecisionMs: DIRECT_CALL_PENDING_DECISION_MS,
        }),
      );
      expect(update).toHaveBeenCalledWith(
        { sessionId: SESSION, directCallEndedAt: expect.anything() as unknown },
        { directCallEndedAt: expect.any(Date) as Date },
      );
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_PENDING_DECISION_MS - 1);
      expect(closeSession).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      // TIMEOUT por el camino de siempre (endSessionIfActive): la solicitud
      // expira y una aprobación posterior recibe el 409 de "ya no espera".
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.TIMEOUT);
      expect(closeSession).toHaveBeenCalledTimes(1);
      expect(registry.hasSession(SESSION)).toBe(false);
      // Ya no hay registro: una decisión tardía no reabre nada.
      bus.publish({ sessionId: SESSION, outcome: 'admitted' });
      await jest.advanceTimersByTimeAsync(0);
      expect(closeSession).toHaveBeenCalledTimes(1);
    });

    it('si la solicitud vence antes de los 2 min, la ventana se acorta a su vencimiento', async () => {
      await service.start(
        input({ requestExpiresAt: new Date(Date.now() + 30_000) }),
      );
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      expect(visitorEvents().at(-1)).toMatchObject({
        requestPending: true,
        pendingDecisionMs: 30_000,
      });
      await jest.advanceTimersByTimeAsync(30_000);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.TIMEOUT);
    });

    it.each([
      ['revoked', () => revoke(HUB)],
      [
        'visitor_left',
        () => void service.abandon(SESSION, SessionStatus.CANCELLED),
      ],
    ])(
      'requestPending es false con %s (la sesión se cierra)',
      async (cause, act) => {
        await startCall();
        act();
        await jest.advanceTimersByTimeAsync(0);
        expect(visitorEvents().at(-1)).toMatchObject({
          phase: 'ended',
          cause,
          requestPending: false,
        });
        expect(visitorEvents().at(-1)).not.toHaveProperty('pendingDecisionMs');
      },
    );

    it('voice_gone: requestPending false (Sofía ya cerró la sesión)', async () => {
      update.mockImplementationOnce(() => {
        if (liveCall) liveCall.terminated = true;
        return Promise.resolve({ affected: 1 });
      });
      await expect(service.start(input())).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(visitorEvents().at(-1)).toMatchObject({
        cause: 'voice_gone',
        requestPending: false,
      });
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

    it('decisión DESPUÉS de cortar sin decidir (dentro de los 2 min): cierra la sesión, cancela el vencimiento y lo avisa a la visita', async () => {
      const callId = await startCall();
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_PENDING_DECISION_MS - 1);
      bus.publish({ sessionId: SESSION, outcome: 'denied' });
      await jest.advanceTimersByTimeAsync(0);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.COMPLETED);
      // Revisión K: aviso explícito al cliente de voz.
      expect(visitorEvents().at(-1)).toEqual({
        type: 'direct_call',
        sessionId: SESSION,
        phase: 'ended',
        callId,
        cause: 'decided',
        requestPending: false,
      });
      await jest.advanceTimersByTimeAsync(REQUEST_TTL_MS + 1);
      expect(closeSession).toHaveBeenCalledTimes(1);
    });

    it('la visita abandona con la llamada ya terminada y pendiente: cierra la sesión una vez, sin otro evento', async () => {
      await startCall();
      service.hangUp(SESSION, { side: 'visitor' });
      const events = visitorEvents().length;
      await service.abandon(SESSION, SessionStatus.CANCELLED);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.CANCELLED);
      expect(visitorEvents()).toHaveLength(events);
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_PENDING_DECISION_MS);
      expect(closeSession).toHaveBeenCalledTimes(1);
      expect(registry.hasSession(SESSION)).toBe(false);
    });

    it('revocar el kiosko con la llamada ya terminada y pendiente: cancela la sesión y el vencimiento', async () => {
      await startCall();
      service.hangUp(SESSION, { side: 'resident', userId: RESIDENT });
      revoke(HUB);
      await jest.advanceTimersByTimeAsync(0);
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.CANCELLED);
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_PENDING_DECISION_MS);
      expect(closeSession).toHaveBeenCalledTimes(1);
      expect(registry.hasSession(SESSION)).toBe(false);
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
  describe('apagado y arranque', () => {
    it('onModuleDestroy: corta la llamada viva, cancela las sesiones traspasadas (viva y pendiente) y espera los DELETE', async () => {
      // Llamada viva en esta sesión.
      const callId = await startCall();
      await connect(callId);
      // Otra sesión con la llamada ya terminada y pendiente de decisión.
      const otherClose = jest.fn().mockResolvedValue(undefined);
      liveCall = newLiveCall();
      await service.start(
        input({ conciergeSessionId: 'otra', closeSession: otherClose }),
      );
      service.hangUp('otra', { side: 'visitor' });

      let deleted = 0;
      signaling.closeResource.mockImplementation(
        () =>
          new Promise<void>((resolve) =>
            setTimeout(() => {
              deleted += 1;
              resolve();
            }, 100),
          ),
      );
      const destroying = service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(100);
      await destroying;

      expect(registry.get(SESSION)).toBeUndefined();
      expect(visitorEvents().at(-1)).toMatchObject({
        phase: 'ended',
        cause: 'shutdown',
        requestPending: false,
      });
      expect(deleted).toBe(2);
      expect(signaling.closeResource).toHaveBeenCalledWith(
        expect.any(String),
        DIRECT_CALL_SHUTDOWN_TIMEOUT_MS,
      );
      expect(closeSession).toHaveBeenCalledWith(SessionStatus.CANCELLED);
      expect(otherClose).toHaveBeenCalledWith(SessionStatus.CANCELLED);
      expect(registry.size).toBe(0);
      // El vencimiento de la pendiente ya no corre.
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_PENDING_DECISION_MS);
      expect(otherClose).toHaveBeenCalledTimes(1);
    });

    it('onModuleDestroy no espera más del tope aunque MediaMTX no responda', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const callId = await startCall();
      await connect(callId);
      const hanging: Array<() => void> = [];
      const hang = () =>
        new Promise<void>((resolve) => {
          hanging.push(resolve);
        });
      signaling.closeResource.mockImplementation(hang);
      closeSession.mockImplementation(hang);
      let done = false;
      const destroying = service.onModuleDestroy().then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(DIRECT_CALL_SHUTDOWN_TIMEOUT_MS - 1);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await destroying;
      expect(done).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Apagado/));
      hanging.forEach((resolve) => resolve());
    });

    it('onModuleDestroy: una llamada que no alcanzó a traspasarse la deja a Sofía (no cierra la sesión)', async () => {
      update.mockImplementationOnce(async () => {
        await service.onModuleDestroy();
        return { affected: 1 };
      });
      await expect(service.start(input())).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(closeSession).not.toHaveBeenCalled();
      expect(registry.size).toBe(0);
    });

    it('onApplicationBootstrap cierra las sesiones huérfanas con una instancia request-scoped propia', async () => {
      cancelOrphans.mockResolvedValueOnce(2);
      service.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      expect(moduleRef.resolve).toHaveBeenCalledTimes(1);
      expect(cancelOrphans).toHaveBeenCalledTimes(1);
    });

    it('un fallo de la limpieza de arranque se registra y no rompe el arranque', async () => {
      const error = jest.spyOn(Logger.prototype, 'error');
      cancelOrphans.mockRejectedValueOnce(new Error('db down'));
      expect(() => service.onApplicationBootstrap()).not.toThrow();
      await jest.advanceTimersByTimeAsync(0);
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/huérfanas/));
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
