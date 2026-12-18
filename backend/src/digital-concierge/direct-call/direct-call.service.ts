import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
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
import { DigitalConciergeService } from '../services/digital-concierge.service';
import {
  DIRECT_CALL_ALREADY_YOURS_MESSAGE,
  DIRECT_CALL_ERROR_CODES,
  DIRECT_CALL_REQUEST_NOT_WAITING_MESSAGE,
  DIRECT_CALL_TAKEN_MESSAGE,
  DIRECT_CALL_VISITOR_GONE_MESSAGE,
  directCallConflict,
} from './direct-call.dto';
import {
  DirectCallRegistry,
  type DirectCallRecord,
} from './direct-call.registry';
import {
  DIRECT_CALL_PEER_NOT_READY_MESSAGE,
  type DirectCallNegotiation,
  DirectCallSignalingService,
  otherSide,
} from './direct-call-signaling.service';
import {
  DIRECT_CALL_CONNECT_TIMEOUT_MS,
  DIRECT_CALL_MAX_DURATION_MS,
  DIRECT_CALL_PENDING_DECISION_MS,
  DIRECT_CALL_RESIDENT_EVENT,
  type DirectCallEndCause,
  type DirectCallEntranceCamera,
  type DirectCallEntranceCameraGrant,
  type DirectCallResidentEvent,
  type DirectCallSide,
  type DirectCallSignalingKind,
  type DirectCallStartResponse,
  type DirectCallVisitorEvent,
} from './direct-call.types';

export const DIRECT_CALL_NOT_LIVE_MESSAGE =
  'La llamada directa ya terminó o no existe';

export const DIRECT_CALL_CAMERA_NOT_ALLOWED_MESSAGE =
  'Esa cámara no es de la entrada de esta llamada';

/** 502 when MediaMTX did not return a session the backend can close with the call. */
export const DIRECT_CALL_CAMERA_NO_SESSION_MESSAGE =
  'No se pudo abrir el video de la cámara';

/** Never wait less than this before closing a session left pending. */
const MIN_PENDING_MS = 5_000;

/**
 * Shutdown: total wait for the MediaMTX DELETEs and the session closes (the
 * process is stopping; whatever does not finish in time is left to MediaMTX's
 * own timeouts and to the boot cleanup of orphaned sessions).
 */
export const DIRECT_CALL_SHUTDOWN_TIMEOUT_MS = 2_000;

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
  /** Who took that earlier direct call (database), if any. */
  answeredByUserId: string | null;
  requestExpiresAt: Date;
  closeSession: (status: SessionStatus) => Promise<void>;
  /**
   * Fresh database read after the claim (review F): is the request still
   * waiting for an answer? (`DigitalConciergeService.isRequestStillWaiting`.)
   */
  isRequestStillWaiting: () => Promise<boolean>;
  /**
   * Cameras of the visitor's entrance (`EntranceCamerasService.forSessionHub`),
   * the only ones the answering resident may watch. Absent or empty: no video.
   */
  entranceCameras?: readonly DirectCallEntranceCamera[];
  /** `ConciergeSession.hubId` of the visitor's kiosk (absent: `null`). */
  hubId?: string | null;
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
 * connect, 3 min of call, 2 min to decide after an end without decision) and
 * the subscriptions (resident decisions, device revocations) outlive the
 * request that started the call. The per-call database work that needs the
 * concierge service (closing the session) goes through the record's
 * `closeSession` hook, like `LiveCallOwner` does for the voice. The only
 * other use, the boot cleanup of orphaned sessions, resolves a throwaway
 * request-scoped instance through `ModuleRef`.
 *
 * Privacy: audits start, who answered, end and cause; never SDP, credentials
 * or audio. Nothing is recorded (`record: no` on MediaMTX).
 */
@Injectable()
export class DirectCallService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DirectCallService.name);
  private unsubscribers: (() => void)[] = [];
  /** MediaMTX DELETEs in flight (awaited, with a cap, on shutdown). */
  private readonly pendingCloses = new Set<Promise<void>>();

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
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.unsubscribers = [
      this.decisionBus.subscribe((decision) => this.onDecision(decision)),
      this.hubGateway.onHubRevoked((hubId) => this.onHubRevoked(hubId)),
      this.visitorGateway.onHubRevoked((hubId) => this.onHubRevoked(hubId)),
    ];
  }

  /**
   * Sessions handed over to a direct call that was live when the backend
   * stopped have nobody left to close them: they are closed as CANCELLED
   * (`DigitalConciergeService.cancelOrphanedDirectCallSessions`). In the
   * background: the boot does not wait for the database.
   */
  onApplicationBootstrap(): void {
    void this.cancelOrphanedSessions();
  }

  /**
   * Shutdown: ends the live calls (`shutdown`), closes every session that was
   * handed over (live or ended-but-pending) as CANCELLED, like the voice's
   * `shutdownCall`, and waits for the MediaMTX DELETEs and the closes for at
   * most `DIRECT_CALL_SHUTDOWN_TIMEOUT_MS` in total.
   */
  async onModuleDestroy(): Promise<void> {
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers = [];
    const sessionCloses: Promise<void>[] = [];
    for (const record of this.registry.all()) {
      if (record.phase !== 'ended') {
        this.finish(record, 'shutdown');
      }
      this.clearTimer(record, 'pendingTimer');
      if (record.voiceHandedOff) {
        sessionCloses.push(
          this.closeSessionOf(record, SessionStatus.CANCELLED),
        );
      } else {
        // Sofía's call still owns the end of the session (her own shutdown).
        this.registry.forget(record.conciergeSessionId);
      }
    }
    const pending = [...this.pendingCloses, ...sessionCloses];
    if (pending.length === 0) {
      return;
    }
    let cap: NodeJS.Timeout | null = null;
    const timedOut = await Promise.race([
      Promise.allSettled(pending).then(() => false),
      new Promise<boolean>((resolve) => {
        cap = setTimeout(() => resolve(true), DIRECT_CALL_SHUTDOWN_TIMEOUT_MS);
        cap.unref();
      }),
    ]);
    if (cap) {
      clearTimeout(cap);
    }
    if (timedOut) {
      this.logger.warn(
        `Apagado: no terminaron a tiempo todos los cierres de llamadas directas (${pending.length} pendientes en total)`,
      );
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
    const existing = this.registry.get(input.conciergeSessionId);
    if (input.alreadyStarted || existing) {
      throw takenConflict(
        (existing?.residentUserId ?? input.answeredByUserId) ===
          input.residentUserId,
      );
    }
    const liveCall = this.liveCalls.get(input.conciergeSessionId);
    if (!liveCall || !isHandOffable(liveCall)) {
      throw directCallConflict(
        DIRECT_CALL_ERROR_CODES.VISITOR_GONE,
        DIRECT_CALL_VISITOR_GONE_MESSAGE,
      );
    }

    const now = Date.now();
    const record: DirectCallRecord = {
      callId: randomUUID(),
      conciergeSessionId: input.conciergeSessionId,
      organizationId: input.organizationId,
      hubId: input.hubId ?? null,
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
      entranceCameras: [...(input.entranceCameras ?? [])],
      cameraResource: null,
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
      throw takenConflict(false);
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
      throw takenConflict(false);
    }

    // Review F: a decision may have landed between `authorizeDirectCall` and
    // the claim (published before this record existed, so `onDecision` never
    // saw it). Re-read the request BEFORE Sofía hands over.
    let stillWaiting = false;
    if (record.phase !== 'ended') {
      try {
        stillWaiting = await input.isRequestStillWaiting();
      } catch (error: unknown) {
        await this.releaseClaim(record, input.sessionRowId);
        throw error;
      }
    }
    if (record.phase === 'ended') {
      // The resident decided while the claim was being confirmed: Sofía still
      // has the call (she announces the decision), nothing to hand over.
      throw notWaitingConflict();
    }
    if (!stillWaiting) {
      await this.releaseClaim(record, input.sessionRowId);
      throw notWaitingConflict();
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
      throw directCallConflict(
        DIRECT_CALL_ERROR_CODES.VISITOR_GONE,
        DIRECT_CALL_VISITOR_GONE_MESSAGE,
      );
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
      entranceCamerasVisible: record.entranceCameras.length > 0,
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
      entranceCameras: record.entranceCameras.map((camera) => ({ ...camera })),
    };
  }

  // ---------------------------------------------------------------- entrance cameras

  /**
   * May this participant watch `cameraId` now? ONLY the resident who took the
   * call (never the visitor, never another resident), only once the call is
   * CONNECTED (both sides published their audio, the same rule as listening:
   * the resident cannot watch the visitor before being heard) and only one of
   * the cameras of the visitor's entrance (snapshot of the start; the caller
   * re-checks the current list with the returned `organizationId`/`hubId`).
   * Throws 404 (no call / another `callId`), 403 (not the answerer, the
   * visitor side or a camera outside the list) or 409 (call ended, or
   * `peer_not_ready` while it is not connected yet: the client retries).
   */
  authorizeEntranceCamera(
    conciergeSessionId: string,
    callId: string,
    participant: DirectCallParticipant,
    cameraId: string,
  ): DirectCallEntranceCameraGrant {
    if (participant.side !== 'resident') {
      throw new ForbiddenException(
        'Solo el residente que tomó la llamada puede ver las cámaras',
      );
    }
    const record = this.liveRecordFor(conciergeSessionId, callId, participant);
    const camera = record.entranceCameras.find(
      (candidate) => candidate.id === cameraId,
    );
    if (!camera) {
      throw new ForbiddenException(DIRECT_CALL_CAMERA_NOT_ALLOWED_MESSAGE);
    }
    if (!record.published.resident || !record.published.visitor) {
      throw directCallConflict(
        DIRECT_CALL_ERROR_CODES.PEER_NOT_READY,
        DIRECT_CALL_PEER_NOT_READY_MESSAGE,
      );
    }
    return {
      camera: { ...camera },
      organizationId: record.organizationId,
      hubId: record.hubId,
    };
  }

  /**
   * Keeps the MediaMTX session of the entrance camera just negotiated: it
   * replaces (and closes) the previous one of the call, and it is closed when
   * the call ends. If the call ended while negotiating, the new session is
   * closed right away and the request gets 409. Audits who watched which
   * camera of which session (never SDP or credentials).
   *
   * Fail-closed: without a valid session URL the video could not be closed
   * with the call, so the previous camera session of the call is closed and
   * the request gets 502 (the SDP answer is never returned).
   */
  attachEntranceCamera(
    conciergeSessionId: string,
    callId: string,
    camera: DirectCallEntranceCamera,
    resource: string | null,
  ): void {
    const record = this.registry.get(conciergeSessionId);
    if (!record || record.callId !== callId || record.phase === 'ended') {
      if (resource) {
        this.closeCameraResource(resource);
      }
      throw new ConflictException(DIRECT_CALL_NOT_LIVE_MESSAGE);
    }
    if (!resource) {
      const previous = record.cameraResource;
      record.cameraResource = null;
      if (previous) {
        this.closeCameraResource(previous);
      }
      this.logger.warn(
        `Llamada directa ${record.callId.slice(0, 8)}: MediaMTX no devolvió una sesión de video cerrable; se rechaza la cámara`,
      );
      throw new BadGatewayException(DIRECT_CALL_CAMERA_NO_SESSION_MESSAGE);
    }
    const previous = record.cameraResource;
    if (previous && previous !== resource) {
      this.closeCameraResource(previous);
    }
    record.cameraResource = resource;
    void this.auditCameraView(record, camera);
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
    if (
      kind === 'whep' &&
      (!record.published[otherSide(side)] || !record.published[side])
    ) {
      // Review B: a side listens only once the other side published AND its
      // own audio is up (the resident cannot hear the visitor without being
      // heard). The client retries `peer_not_ready` within the connect window.
      throw directCallConflict(
        DIRECT_CALL_ERROR_CODES.PEER_NOT_READY,
        DIRECT_CALL_PEER_NOT_READY_MESSAGE,
      );
    }
    const negotiation: DirectCallNegotiation = await this.signaling.negotiate(
      record.callId,
      side,
      kind,
      offer,
    );
    if (record.phase === 'ended') {
      // Ended while negotiating: close what was just opened.
      if (negotiation.resource) {
        this.closeResource(negotiation.resource);
      }
      throw new ConflictException(DIRECT_CALL_NOT_LIVE_MESSAGE);
    }
    if (negotiation.resource) {
      const key = `${side}:${kind}` as const;
      const previous = record.resources.get(key);
      if (previous && previous !== negotiation.resource) {
        // A retry replaces the previous session of the same side and kind.
        this.closeResource(previous);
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
      entranceCamerasVisible: record.entranceCameras.length > 0,
    });
    this.emitToResidents(record, 'connected');
    this.logger.log(
      `Llamada directa ${record.callId.slice(0, 8)} conectada (sesión ${record.conciergeSessionId.slice(0, 8)})`,
    );
  }

  /**
   * Ends a live call once: timers, MediaMTX sessions, device slot, database
   * stamp, audit and events. Without a decision the request stays pending in
   * the resident's app for `DIRECT_CALL_PENDING_DECISION_MS` at most
   * (`pendingTimer`, then TIMEOUT); with one, the session is closed (Sofía is
   * no longer there to close it).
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
      this.closeResource(
        resource,
        cause === 'shutdown' ? DIRECT_CALL_SHUTDOWN_TIMEOUT_MS : undefined,
      );
    }
    record.resources.clear();
    if (record.cameraResource) {
      this.closeCameraResource(
        record.cameraResource,
        cause === 'shutdown' ? DIRECT_CALL_SHUTDOWN_TIMEOUT_MS : undefined,
      );
      record.cameraResource = null;
    }
    this.liveCalls.releaseDirectCallHold(
      record.deviceKey,
      record.conciergeSessionId,
    );

    // Only these ends leave the request answerable (for a short window);
    // revoked, shutdown and voice_gone close (or already closed) the session.
    const requestPending =
      !record.decided &&
      options.keepPending !== false &&
      record.voiceHandedOff &&
      PENDING_END_CAUSES.has(cause);
    const pendingDecisionMs = requestPending
      ? this.pendingDecisionDelay(record)
      : null;
    this.emitToVisitor(record, {
      type: 'direct_call',
      sessionId: record.conciergeSessionId,
      phase: 'ended',
      callId: record.callId,
      cause,
      requestPending,
      ...(pendingDecisionMs !== null ? { pendingDecisionMs } : {}),
    });
    this.emitToResidents(record, 'ended', cause, pendingDecisionMs);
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
    // Pending: the resident can still decide from the app for a short window
    // (`DIRECT_CALL_PENDING_DECISION_MS`, or less if the request expires
    // first); then the session is closed as a timeout and its request expires,
    // so a late approval gets the usual 409 and opens nothing.
    record.pendingTimer = this.startTimer(
      () => void this.closeSessionOf(record, SessionStatus.TIMEOUT),
      pendingDecisionMs ?? this.pendingDecisionDelay(record),
    );
  }

  /** How long the request stays answerable after an end without decision. */
  private pendingDecisionDelay(record: DirectCallRecord): number {
    return Math.min(
      DIRECT_CALL_PENDING_DECISION_MS,
      Math.max(MIN_PENDING_MS, record.requestExpiresAt - Date.now()),
    );
  }

  /** Best-effort DELETE of a MediaMTX session, tracked for the shutdown wait. */
  private closeResource(resource: string, timeoutMs?: number): void {
    const closing = (
      timeoutMs === undefined
        ? this.signaling.closeResource(resource)
        : this.signaling.closeResource(resource, timeoutMs)
    ).catch(() => undefined);
    this.pendingCloses.add(closing);
    void closing.finally(() => this.pendingCloses.delete(closing));
  }

  /** Best-effort DELETE of an entrance camera session, tracked for the shutdown wait. */
  private closeCameraResource(resource: string, timeoutMs?: number): void {
    const closing = (
      timeoutMs === undefined
        ? this.signaling.closeCameraResource(resource)
        : this.signaling.closeCameraResource(resource, timeoutMs)
    ).catch(() => undefined);
    this.pendingCloses.add(closing);
    void closing.finally(() => this.pendingCloses.delete(closing));
  }

  /** Who watched which entrance camera, in which session and call. Best-effort. */
  private async auditCameraView(
    record: DirectCallRecord,
    camera: DirectCallEntranceCamera,
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.STREAMS,
        action: AuditAction.READ,
        userId: record.residentUserId,
        organizationId: record.organizationId,
        entityType: 'Stream',
        entityId: camera.id,
        entityLabel: camera.name,
        newValue: {
          via: 'direct-call',
          conciergeSessionId: record.conciergeSessionId,
          callId: record.callId,
          cameraId: camera.id,
        },
        description:
          'El residente que contestó la llamada directa vio una cámara de la entrada',
      });
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo auditar la vista de cámara de la llamada directa ${record.callId.slice(0, 8)}: ${errorMessage(error)}`,
      );
    }
  }

  private async cancelOrphanedSessions(): Promise<void> {
    try {
      const conciergeService = await this.moduleRef.resolve(
        DigitalConciergeService,
        ContextIdFactory.create(),
      );
      const closed = await conciergeService.cancelOrphanedDirectCallSessions();
      if (closed > 0) {
        this.logger.warn(
          `Arranque: ${closed} sesión(es) con una llamada directa cortada por el reinicio se cerraron como CANCELLED`,
        );
      }
    } catch (error: unknown) {
      this.logger.error(
        `No se pudieron cerrar las sesiones huérfanas de llamadas directas: ${errorMessage(error)}`,
      );
    }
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
    // Review K: the voice client is told explicitly (it also learns the
    // outcome from `visitor:response`, which stays the source of the result).
    this.emitToVisitor(record, {
      type: 'direct_call',
      sessionId: record.conciergeSessionId,
      phase: 'ended',
      callId: record.callId,
      cause: 'decided',
      requestPending: false,
    });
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

  /**
   * Review F: the claim is given back (memory and database) when the request
   * turned out to be decided right after it; nothing was handed over or
   * announced. Best-effort on the database (the session is closing anyway).
   */
  private async releaseClaim(
    record: DirectCallRecord,
    sessionRowId: string,
  ): Promise<void> {
    this.registry.forget(record.conciergeSessionId);
    try {
      await this.sessionRepository.update(
        {
          id: sessionRowId,
          directCallAnsweredByUserId: record.residentUserId,
          directCallEndedAt: IsNull(),
        },
        { directCallStartedAt: null, directCallAnsweredByUserId: null },
      );
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo liberar el claim de la llamada directa ${record.callId.slice(0, 8)}: ${errorMessage(error)}`,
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
    pendingDecisionMs: number | null = null,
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
        ...(pendingDecisionMs !== null ? { pendingDecisionMs } : {}),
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

/**
 * Ends that leave the request answerable for `DIRECT_CALL_PENDING_DECISION_MS`
 * (`decided` closes it; `visitor_left`, `revoked`, `shutdown` close the
 * session; `voice_gone` happens before the handover).
 */
const PENDING_END_CAUSES: ReadonlySet<DirectCallEndCause> = new Set([
  'resident_hangup',
  'visitor_hangup',
  'connect_timeout',
  'max_duration',
]);

/** 409 `direct_call_taken`; `byYou`: the same resident already had the call. */
function takenConflict(byYou: boolean): ConflictException {
  return directCallConflict(
    DIRECT_CALL_ERROR_CODES.DIRECT_CALL_TAKEN,
    byYou ? DIRECT_CALL_ALREADY_YOURS_MESSAGE : DIRECT_CALL_TAKEN_MESSAGE,
  );
}

function notWaitingConflict(): ConflictException {
  return directCallConflict(
    DIRECT_CALL_ERROR_CODES.REQUEST_NOT_WAITING,
    DIRECT_CALL_REQUEST_NOT_WAITING_MESSAGE,
  );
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
