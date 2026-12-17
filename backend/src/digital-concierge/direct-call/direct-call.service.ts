import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { errorMessage } from '../../common/utils/error-message.util';
import { HubGateway } from '../../hub/hub.gateway';
import { NotificationsGateway } from '../../notifications/notifications.gateway';
import {
  ConciergeSession,
  SessionStatus,
} from '../entities/concierge-session.entity';
import {
  LiveCallRegistry,
  type LiveCall,
} from '../services/live-call.registry';
import {
  ResidentDecisionBus,
  type ResidentDecision,
} from '../services/resident-decision.bus';
import {
  ConciergeEventRouter,
  type ConciergeEventTarget,
} from '../virtual-access/concierge-event-router';
import { VisitorGateway } from '../virtual-access/visitor.gateway';
import {
  DirectCallRegistry,
  type DirectCallRecord,
} from './direct-call.registry';
import {
  type DirectCallNegotiation,
  DirectCallSignalingService,
} from './direct-call-signaling.service';
import {
  DIRECT_CALL_CONNECT_TIMEOUT_MS,
  DIRECT_CALL_MAX_DURATION_MS,
  DIRECT_CALL_RESIDENT_EVENT,
  type DirectCallEndCause,
  type DirectCallResidentEvent,
  type DirectCallSide,
  type DirectCallSignalingKind,
  type DirectCallStartResponse,
  type DirectCallVisitorEvent,
} from './direct-call.types';

/** Conflict messages (shown to the resident). */
export const DIRECT_CALL_TAKEN_MESSAGE =
  'Otro residente ya tomó la llamada con esta visita';
export const DIRECT_CALL_VISITOR_GONE_MESSAGE =
  'La visita ya no está en la llamada: no se puede hablar con ella ahora';
export const DIRECT_CALL_NOT_LIVE_MESSAGE =
  'La llamada directa ya terminó o no existe';

/** Never wait less than this before closing a session left pending. */
const MIN_PENDING_MS = 5_000;

/** What the resident's request already verified (`DigitalConciergeService.authorizeDirectCall`). */
export interface DirectCallStartInput {
  conciergeSessionId: string;
  /** `ConciergeSession.id` (primary key). */
  sessionRowId: string;
  organizationId: string;
  residentUserId: string;
  notifiedResidentIds: readonly string[];
  /** Session already marked with a direct call in the database. */
  alreadyStarted: boolean;
  requestExpiresAt: Date;
  closeSession: (status: SessionStatus) => Promise<void>;
}

/** Who calls a signaling or hang-up route, already authorized for the session. */
export type DirectCallParticipant =
  | { side: 'resident'; userId: string }
  | { side: 'visitor' };

/**
 * Lifecycle of the direct visitor-resident call
 * (docs/modulos/kiosco-voz-gpt-live.md, "Llamada directa con el residente").
 *
 * SINGLETON without request-scoped dependencies: the timers (30 s to
 * connect, 3 min of call, request expiry after an end without decision) and
 * the subscriptions (resident decisions, device revocations) outlive the
 * request that started the call. The per-call database work that needs the
 * concierge service (closing the session) goes through the record's
 * `closeSession` hook, like `LiveCallOwner` does for the voice.
 *
 * Privacy: audits start, who answered, end and cause; never SDP, credentials
 * or audio. Nothing is recorded (`record: no` on MediaMTX).
 */
@Injectable()
export class DirectCallService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DirectCallService.name);
  private unsubscribers: (() => void)[] = [];

  constructor(
    private readonly registry: DirectCallRegistry,
    private readonly liveCalls: LiveCallRegistry,
    private readonly signaling: DirectCallSignalingService,
    private readonly eventRouter: ConciergeEventRouter,
    private readonly notificationsGateway: NotificationsGateway,
    private readonly auditService: AuditService,
    private readonly decisionBus: ResidentDecisionBus,
    private readonly hubGateway: HubGateway,
    private readonly visitorGateway: VisitorGateway,
    @InjectRepository(ConciergeSession)
    private readonly sessionRepository: Repository<ConciergeSession>,
  ) {}

  onModuleInit(): void {
    this.unsubscribers = [
      this.decisionBus.subscribe((decision) => this.onDecision(decision)),
      this.hubGateway.onHubRevoked((hubId) => this.onHubRevoked(hubId)),
      this.visitorGateway.onHubRevoked((hubId) => this.onHubRevoked(hubId)),
    ];
  }

  onModuleDestroy(): void {
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers = [];
    for (const record of this.registry.all()) {
      if (record.phase !== 'ended') {
        this.finish(record, 'shutdown');
      }
      this.clearTimer(record, 'pendingTimer');
    }
  }

  // ---------------------------------------------------------------- queries

  /**
   * Can a resident start a direct call now? The visitor is still on a live
   * voice call with Sofía and nobody took a direct call for this session.
   * (`awaitingResponse` of the request is checked by the caller.)
   */
  canTalk(conciergeSessionId: string, alreadyStarted: boolean): boolean {
    if (alreadyStarted || this.registry.hasSession(conciergeSessionId)) {
      return false;
    }
    const call = this.liveCalls.get(conciergeSessionId);
    return call !== undefined && isHandOffable(call);
  }

  /** Did this session hand over to a direct call (live or ended but pending)? */
  hasDirectCall(conciergeSessionId: string): boolean {
    return this.registry.hasSession(conciergeSessionId);
  }

  // ---------------------------------------------------------------- start

  /**
   * The resident takes the call ("Hablar"). Atomic claim: the first resident
   * wins (in memory, synchronous) and the database confirms it with a
   * conditional UPDATE (`directCallStartedAt IS NULL`); everyone else gets 409.
   * Then Sofía says one phrase and her session with OpenAI is closed
   * (`LiveCallOwner.handOffToDirectCall`), without ending the request.
   */
  async start(input: DirectCallStartInput): Promise<DirectCallStartResponse> {
    if (
      input.alreadyStarted ||
      this.registry.hasSession(input.conciergeSessionId)
    ) {
      throw new ConflictException(DIRECT_CALL_TAKEN_MESSAGE);
    }
    const liveCall = this.liveCalls.get(input.conciergeSessionId);
    if (!liveCall || !isHandOffable(liveCall)) {
      throw new ConflictException(DIRECT_CALL_VISITOR_GONE_MESSAGE);
    }

    const now = Date.now();
    const record: DirectCallRecord = {
      callId: randomUUID(),
      conciergeSessionId: input.conciergeSessionId,
      organizationId: input.organizationId,
      residentUserId: input.residentUserId,
      notifiedResidentIds: [...input.notifiedResidentIds],
      visitorTarget: liveCall.target,
      deviceKey: liveCall.deviceKey,
      startedAt: now,
      requestExpiresAt: input.requestExpiresAt.getTime(),
      closeSession: input.closeSession,
      phase: 'ringing',
      published: { visitor: false, resident: false },
      resources: new Map(),
      connectedAt: null,
      endedAt: null,
      endCause: null,
      decided: false,
      voiceHandedOff: false,
      connectTimer: null,
      maxTimer: null,
      pendingTimer: null,
    };
    // Synchronous claim: two residents at the same time cannot both pass.
    if (!this.registry.claim(record)) {
      throw new ConflictException(DIRECT_CALL_TAKEN_MESSAGE);
    }

    let confirmed = false;
    try {
      const result = await this.sessionRepository.update(
        { id: input.sessionRowId, directCallStartedAt: IsNull() },
        {
          directCallStartedAt: new Date(now),
          directCallAnsweredByUserId: input.residentUserId,
        },
      );
      confirmed = (result?.affected ?? 0) === 1;
    } catch (error: unknown) {
      this.registry.forget(input.conciergeSessionId);
      throw error;
    }
    if (!confirmed) {
      // Another process/instance (or a restart) already used the session.
      this.registry.forget(input.conciergeSessionId);
      throw new ConflictException(DIRECT_CALL_TAKEN_MESSAGE);
    }

    if (record.phase === 'ended') {
      // The resident decided while the claim was being confirmed: Sofía still
      // has the call (she announces the decision), nothing to hand over.
      throw new ConflictException(
        'La solicitud ya no está esperando una respuesta',
      );
    }
    // The device stays busy while the direct call lives (no second voice call).
    this.liveCalls.holdForDirectCall(
      record.deviceKey,
      record.conciergeSessionId,
    );
    const current = this.liveCalls.get(input.conciergeSessionId);
    const handedOff =
      current !== undefined &&
      isHandOffable(current) &&
      current.owner.handOffToDirectCall(current);
    if (!handedOff) {
      // The visitor left while the claim was being confirmed.
      this.finish(record, 'voice_gone');
      throw new ConflictException(DIRECT_CALL_VISITOR_GONE_MESSAGE);
    }
    record.voiceHandedOff = true;

    record.connectTimer = this.startTimer(
      () => this.finish(record, 'connect_timeout'),
      DIRECT_CALL_CONNECT_TIMEOUT_MS,
    );
    this.emitToVisitor(record, {
      type: 'direct_call',
      sessionId: record.conciergeSessionId,
      phase: 'ringing',
      callId: record.callId,
      connectTimeoutMs: DIRECT_CALL_CONNECT_TIMEOUT_MS,
      maxDurationMs: DIRECT_CALL_MAX_DURATION_MS,
    });
    this.emitToResidents(record, 'ringing');
    void this.audit(record, 'started');
    this.logger.log(
      `Llamada directa ${record.callId.slice(0, 8)} iniciada: sesión ${record.conciergeSessionId.slice(0, 8)} (contesta el usuario ${record.residentUserId})`,
    );

    return {
      sessionId: record.conciergeSessionId,
      callId: record.callId,
      side: 'resident',
      phase: 'ringing',
      connectTimeoutMs: DIRECT_CALL_CONNECT_TIMEOUT_MS,
      maxDurationMs: DIRECT_CALL_MAX_DURATION_MS,
    };
  }

  // ---------------------------------------------------------------- signaling

  /**
   * WHIP (publish own audio) or WHEP (read the other side) of one participant.
   * The participant was already authorized for the session by the caller;
   * here: the call is live, `callId` is THIS session's call and, on the
   * resident side, the user is the one who took it.
   */
  async negotiate(
    conciergeSessionId: string,
    callId: string,
    participant: DirectCallParticipant,
    kind: DirectCallSignalingKind,
    offer: string,
  ): Promise<{ answer: string }> {
    const record = this.liveRecordFor(conciergeSessionId, callId, participant);
    const side = participant.side;
    const negotiation: DirectCallNegotiation = await this.signaling.negotiate(
      record.callId,
      side,
      kind,
      offer,
    );
    if (record.phase === 'ended') {
      // Ended while negotiating: close what was just opened.
      if (negotiation.resource) {
        void this.signaling.closeResource(negotiation.resource);
      }
      throw new ConflictException(DIRECT_CALL_NOT_LIVE_MESSAGE);
    }
    if (negotiation.resource) {
      const key = `${side}:${kind}` as const;
      const previous = record.resources.get(key);
      if (previous && previous !== negotiation.resource) {
        // A retry replaces the previous session of the same side and kind.
        void this.signaling.closeResource(previous);
      }
      record.resources.set(key, negotiation.resource);
    }
    if (kind === 'whip') {
      this.markPublished(record, side);
    }
    return { answer: negotiation.answer };
  }

  // ---------------------------------------------------------------- end

  /** A participant hangs up. Idempotent: an ended call answers without error. */
  hangUp(
    conciergeSessionId: string,
    participant: DirectCallParticipant,
  ): { ended: boolean } {
    const record = this.registry.get(conciergeSessionId);
    if (!record) {
      throw new NotFoundException(DIRECT_CALL_NOT_LIVE_MESSAGE);
    }
    this.assertResidentIsAnswerer(record, participant);
    if (record.phase === 'ended') {
      return { ended: false };
    }
    this.finish(
      record,
      participant.side === 'resident' ? 'resident_hangup' : 'visitor_hangup',
    );
    return { ended: true };
  }

  /**
   * The visitor abandons the whole session (`/voice/sessions/:id/end`): ends
   * the direct call if live and closes the session with `status`.
   */
  async abandon(
    conciergeSessionId: string,
    status: SessionStatus,
  ): Promise<void> {
    const record = this.registry.get(conciergeSessionId);
    if (!record) {
      return;
    }
    if (record.phase !== 'ended') {
      this.finish(record, 'visitor_left', { keepPending: false });
    }
    await this.closeSessionOf(record, status);
  }

  // ---------------------------------------------------------------- internals

  private liveRecordFor(
    conciergeSessionId: string,
    callId: string,
    participant: DirectCallParticipant,
  ): DirectCallRecord {
    const record = this.registry.get(conciergeSessionId);
    if (!record || record.callId !== callId) {
      throw new NotFoundException(DIRECT_CALL_NOT_LIVE_MESSAGE);
    }
    this.assertResidentIsAnswerer(record, participant);
    if (record.phase === 'ended') {
      throw new ConflictException(DIRECT_CALL_NOT_LIVE_MESSAGE);
    }
    return record;
  }

  private assertResidentIsAnswerer(
    record: DirectCallRecord,
    participant: DirectCallParticipant,
  ): void {
    if (
      participant.side === 'resident' &&
      participant.userId !== record.residentUserId
    ) {
      throw new ForbiddenException(
        'Solo el residente que tomó la llamada puede usarla',
      );
    }
  }

  private markPublished(record: DirectCallRecord, side: DirectCallSide): void {
    record.published[side] = true;
    if (
      record.phase !== 'ringing' ||
      !record.published.visitor ||
      !record.published.resident
    ) {
      return;
    }
    record.phase = 'connected';
    record.connectedAt = Date.now();
    this.clearTimer(record, 'connectTimer');
    record.maxTimer = this.startTimer(
      () => this.finish(record, 'max_duration'),
      DIRECT_CALL_MAX_DURATION_MS,
    );
    this.emitToVisitor(record, {
      type: 'direct_call',
      sessionId: record.conciergeSessionId,
      phase: 'connected',
      callId: record.callId,
      maxDurationMs: DIRECT_CALL_MAX_DURATION_MS,
    });
    this.emitToResidents(record, 'connected');
    this.logger.log(
      `Llamada directa ${record.callId.slice(0, 8)} conectada (sesión ${record.conciergeSessionId.slice(0, 8)})`,
    );
  }

  /**
   * Ends a live call once: timers, MediaMTX sessions, device slot, database
   * stamp, audit and events. Without a decision the request stays pending in
   * the resident's app until it expires (`pendingTimer`); with one, the
   * session is closed (Sofía is no longer there to close it).
   */
  private finish(
    record: DirectCallRecord,
    cause: DirectCallEndCause,
    options: { keepPending?: boolean } = {},
  ): void {
    if (record.phase === 'ended') {
      return;
    }
    record.phase = 'ended';
    record.endedAt = Date.now();
    record.endCause = cause;
    this.clearTimer(record, 'connectTimer');
    this.clearTimer(record, 'maxTimer');
    for (const resource of record.resources.values()) {
      void this.signaling.closeResource(resource);
    }
    record.resources.clear();
    this.liveCalls.releaseDirectCallHold(
      record.deviceKey,
      record.conciergeSessionId,
    );

    const requestPending = !record.decided && cause !== 'voice_gone';
    this.emitToVisitor(record, {
      type: 'direct_call',
      sessionId: record.conciergeSessionId,
      phase: 'ended',
      callId: record.callId,
      cause,
      requestPending: requestPending && options.keepPending !== false,
    });
    this.emitToResidents(record, 'ended', cause);
    void this.stampEnded(record);
    void this.audit(record, 'ended');
    this.logger.log(
      `Llamada directa ${record.callId.slice(0, 8)} terminada: causa=${cause} duración=${Math.round((record.endedAt - record.startedAt) / 1000)}s decidida=${String(record.decided)}`,
    );

    if (cause === 'shutdown' || options.keepPending === false) {
      return;
    }
    if (!record.voiceHandedOff) {
      // Never handed over (decision or exit before the handover): Sofía's
      // call still owns the end of the session.
      this.registry.forget(record.conciergeSessionId);
      return;
    }
    if (record.decided) {
      void this.closeSessionOf(record, SessionStatus.COMPLETED);
      return;
    }
    if (cause === 'revoked') {
      void this.closeSessionOf(record, SessionStatus.CANCELLED);
      return;
    }
    if (cause === 'voice_gone') {
      // Sofía's call already ended on its own and closed the session.
      this.registry.forget(record.conciergeSessionId);
      return;
    }
    // Pending: the resident can still decide from the app until the request
    // expires; then the session is closed (and its request expired) as a timeout.
    const delay = Math.max(
      MIN_PENDING_MS,
      record.requestExpiresAt - Date.now(),
    );
    record.pendingTimer = this.startTimer(
      () => void this.closeSessionOf(record, SessionStatus.TIMEOUT),
      delay,
    );
  }

  private onDecision(decision: ResidentDecision): void {
    const record = this.registry.get(decision.sessionId);
    if (!record) {
      return;
    }
    if (record.phase !== 'ended') {
      // The decision during the call: same `/respond`, same opening; the
      // call closes by itself afterwards.
      record.decided = true;
      this.finish(record, 'decided');
      return;
    }
    // Decision after the call ended without one: nobody else closes the session.
    record.decided = true;
    void this.closeSessionOf(record, SessionStatus.COMPLETED);
  }

  private onHubRevoked(hubId: string): void {
    for (const record of this.registry.all()) {
      if (record.visitorTarget.hubId !== hubId) {
        continue;
      }
      if (record.phase !== 'ended') {
        this.finish(record, 'revoked');
      } else {
        void this.closeSessionOf(record, SessionStatus.CANCELLED);
      }
    }
  }

  /** Closes the session once (idempotent hook) and forgets the record. */
  private async closeSessionOf(
    record: DirectCallRecord,
    status: SessionStatus,
  ): Promise<void> {
    this.clearTimer(record, 'pendingTimer');
    this.registry.forget(record.conciergeSessionId);
    try {
      await record.closeSession(status);
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo cerrar la sesión ${record.conciergeSessionId.slice(0, 8)} tras la llamada directa: ${errorMessage(error)}`,
      );
    }
  }

  private async stampEnded(record: DirectCallRecord): Promise<void> {
    try {
      await this.sessionRepository.update(
        { sessionId: record.conciergeSessionId, directCallEndedAt: IsNull() },
        { directCallEndedAt: new Date(record.endedAt ?? Date.now()) },
      );
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo registrar el fin de la llamada directa ${record.callId.slice(0, 8)}: ${errorMessage(error)}`,
      );
    }
  }

  /** Start, who answered, end and cause. Never SDP, credentials or audio. Best-effort. */
  private async audit(
    record: DirectCallRecord,
    event: 'started' | 'ended',
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: event === 'started' ? AuditAction.CREATE : AuditAction.UPDATE,
        userId: record.residentUserId,
        organizationId: record.organizationId,
        entityType: 'ConciergeSession',
        entityId: record.conciergeSessionId,
        entityLabel: 'Llamada directa con la visita',
        newValue: {
          directCall: event,
          callId: record.callId,
          answeredByUserId: record.residentUserId,
          ...(event === 'ended'
            ? {
                cause: record.endCause,
                connected: record.connectedAt !== null,
                durationSeconds: Math.round(
                  ((record.endedAt ?? Date.now()) - record.startedAt) / 1000,
                ),
                decided: record.decided,
              }
            : {}),
        },
        description:
          event === 'started'
            ? 'Un residente tomó la llamada directa con la visita'
            : `Terminó la llamada directa con la visita (${record.endCause ?? 'sin causa'})`,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo auditar la llamada directa ${record.callId.slice(0, 8)}: ${errorMessage(error)}`,
      );
    }
  }

  private emitToVisitor(
    record: DirectCallRecord,
    event: DirectCallVisitorEvent,
  ): void {
    const target: ConciergeEventTarget = record.visitorTarget;
    try {
      this.eventRouter.sendVoiceEvent(target, event);
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo avisar a la visita de la llamada directa ${record.callId.slice(0, 8)}: ${errorMessage(error)}`,
      );
    }
  }

  private emitToResidents(
    record: DirectCallRecord,
    phase: DirectCallResidentEvent['phase'],
    cause?: DirectCallEndCause,
  ): void {
    const recipients = new Set([
      ...record.notifiedResidentIds,
      record.residentUserId,
    ]);
    for (const userId of recipients) {
      const payload: DirectCallResidentEvent = {
        sessionId: record.conciergeSessionId,
        callId: record.callId,
        phase,
        answeredByYou: userId === record.residentUserId,
        ...(cause ? { cause } : {}),
      };
      try {
        this.notificationsGateway.sendToUser(
          userId,
          DIRECT_CALL_RESIDENT_EVENT,
          payload,
        );
      } catch (error: unknown) {
        this.logger.warn(
          `No se pudo avisar a un residente de la llamada directa ${record.callId.slice(0, 8)}: ${errorMessage(error)}`,
        );
      }
    }
  }

  private startTimer(callback: () => void, delayMs: number): NodeJS.Timeout {
    const timer = setTimeout(callback, delayMs);
    timer.unref();
    return timer;
  }

  private clearTimer(
    record: DirectCallRecord,
    key: 'connectTimer' | 'maxTimer' | 'pendingTimer',
  ): void {
    const timer = record[key];
    if (timer) {
      clearTimeout(timer);
      record[key] = null;
    }
  }
}

/** Sofía's call can still hand over: alive, not closing and not handed over yet. */
export function isHandOffable(call: LiveCall): boolean {
  return (
    !call.terminated &&
    !call.closeRequested &&
    !call.handedOff &&
    !call.closing.isWrapping()
  );
}
