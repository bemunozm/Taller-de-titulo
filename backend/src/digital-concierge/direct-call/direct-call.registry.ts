import { Injectable } from '@nestjs/common';
import type { SessionStatus } from '../entities/concierge-session.entity';
import type { ConciergeEventTarget } from '../virtual-access/concierge-event-router';
import type {
  DirectCallEndCause,
  DirectCallEntranceCamera,
  DirectCallSide,
  DirectCallSignalingKind,
} from './direct-call.types';

/** Live phases kept in memory (`requested` is only a flag on the request). */
export type DirectCallRecordPhase = 'ringing' | 'connected' | 'ended';

/**
 * State of ONE direct call (memory of this process, like the voice call).
 * Mutable fields are only written by `DirectCallService`.
 */
export interface DirectCallRecord {
  readonly callId: string;
  /** `ConciergeSession.sessionId` (public id). */
  readonly conciergeSessionId: string;
  readonly organizationId: string;
  /**
   * `ConciergeSession.hubId` (`Hub.hubId`) of the visitor's kiosk: where each
   * entrance camera request re-checks the CURRENT list (`null`: no kiosk).
   */
  readonly hubId: string | null;
  /** Resident who took the call (the only human allowed on the resident side). */
  readonly residentUserId: string;
  /** Residents notified of the request (they get the phase events). */
  readonly notifiedResidentIds: readonly string[];
  /** Owner of the visitor side (fixed kiosk on `/hub`, phone on `/visitor`). */
  readonly visitorTarget: ConciergeEventTarget;
  /** Device slot held while the call is live (`liveCallDeviceKey`). */
  readonly deviceKey: string;
  readonly startedAt: number;
  /** When the request expires (end of the "pending" state after the call). */
  readonly requestExpiresAt: number;
  /**
   * Closes the `ConciergeSession` (idempotent, `endSessionIfActive` of the
   * instance that created the call). Sofía is gone after the handover, so the
   * direct call owns the end of the session.
   */
  readonly closeSession: (status: SessionStatus) => Promise<void>;
  phase: DirectCallRecordPhase;
  published: Record<DirectCallSide, boolean>;
  /** MediaMTX resource URLs (`Location`) of the open WHIP/WHEP sessions. */
  resources: Map<`${DirectCallSide}:${DirectCallSignalingKind}`, string>;
  /**
   * Cameras of the visitor's entrance (snapshot at the start of the call):
   * the ONLY cameras the answering resident may watch during the call.
   */
  readonly entranceCameras: readonly DirectCallEntranceCamera[];
  /**
   * MediaMTX WHEP session of the entrance camera being watched (one at a
   * time: switching cameras closes the previous one). Closed when the call ends.
   */
  cameraResource: string | null;
  connectedAt: number | null;
  endedAt: number | null;
  endCause: DirectCallEndCause | null;
  /** The resident approved or rejected while the call was live. */
  decided: boolean;
  /**
   * Sofía's call was handed over (her OpenAI session is closing without
   * closing the `ConciergeSession`). Until then the voice call still owns the
   * end of the session.
   */
  voiceHandedOff: boolean;
  connectTimer: NodeJS.Timeout | null;
  maxTimer: NodeJS.Timeout | null;
  /** After an end without decision: closes the session when the request expires. */
  pendingTimer: NodeJS.Timeout | null;
}

/**
 * Registry of the direct calls of this process. SINGLETON without
 * dependencies: `MediamtxAuthService` reads it to accept only live calls, and
 * `DirectCallService` (also a singleton) owns the transitions.
 *
 * One direct call per `ConciergeSession` at most: a session keeps its record
 * (also once ended) until the session itself is closed, so a second claim is
 * rejected without touching the database. `claim` is synchronous: two
 * residents taking the call at the same time cannot both win.
 *
 * LIMIT: memory of THIS process (a single backend instance), like the voice.
 */
@Injectable()
export class DirectCallRegistry {
  private readonly bySession = new Map<string, DirectCallRecord>();
  private readonly byCallId = new Map<string, DirectCallRecord>();

  /** Atomic claim: `false` if the session already had a direct call. */
  claim(record: DirectCallRecord): boolean {
    if (this.bySession.has(record.conciergeSessionId)) {
      return false;
    }
    this.bySession.set(record.conciergeSessionId, record);
    this.byCallId.set(record.callId, record);
    return true;
  }

  get(conciergeSessionId: string): DirectCallRecord | undefined {
    return this.bySession.get(conciergeSessionId);
  }

  getByCallId(callId: string): DirectCallRecord | undefined {
    return this.byCallId.get(callId);
  }

  /** Is the call ringing or connected (its paths may carry audio)? */
  isLive(callId: string): boolean {
    const record = this.byCallId.get(callId);
    return record !== undefined && record.phase !== 'ended';
  }

  /** Did this session already have a direct call (live or ended)? */
  hasSession(conciergeSessionId: string): boolean {
    return this.bySession.has(conciergeSessionId);
  }

  /** Live (ringing or connected) calls. */
  live(): DirectCallRecord[] {
    return [...this.byCallId.values()].filter(
      (record) => record.phase !== 'ended',
    );
  }

  /** Every record (live and ended-but-pending), e.g. for shutdown. */
  all(): DirectCallRecord[] {
    return [...this.byCallId.values()];
  }

  /** Drops the record once its session is closed. */
  forget(conciergeSessionId: string): void {
    const record = this.bySession.get(conciergeSessionId);
    if (!record) {
      return;
    }
    this.bySession.delete(conciergeSessionId);
    this.byCallId.delete(record.callId);
  }

  get size(): number {
    return this.bySession.size;
  }
}
