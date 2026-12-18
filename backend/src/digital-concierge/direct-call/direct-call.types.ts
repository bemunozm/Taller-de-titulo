/**
 * Direct audio call between the visitor and a resident
 * (docs/modulos/kiosco-voz-gpt-live.md, "Llamada directa con el residente").
 *
 * Transport: the central MediaMTX relays the audio. Each call has two
 * ephemeral paths, `call/<callId>/visitor` and `call/<callId>/resident`: each
 * side PUBLISHES its microphone to its own path (WHIP) and READS the other one
 * (WHEP). Signaling goes through the backend; nothing is recorded.
 */

/** One side of a direct call (also the last segment of its MediaMTX path). */
export type DirectCallSide = 'visitor' | 'resident';

export const DIRECT_CALL_SIDES: readonly DirectCallSide[] = [
  'visitor',
  'resident',
];

/**
 * Phase of a direct call:
 *  - `requested`: the visitor asked Sofía to talk with the resident (only a
 *    flag on the request, `visitorWantsToTalk`; nothing is connected);
 *  - `ringing`: the resident took the call; paths are ready and Sofía is
 *    handing over;
 *  - `connected`: both sides published their audio;
 *  - `ended`: finished (see `DirectCallEndCause`).
 */
export type DirectCallPhase = 'requested' | 'ringing' | 'connected' | 'ended';

/** Why a direct call ended. */
export type DirectCallEndCause =
  /** The resident hung up. */
  | 'resident_hangup'
  /** The visitor hung up. */
  | 'visitor_hangup'
  /** The visitor left the whole session (`/voice/sessions/:id/end`). */
  | 'visitor_left'
  /** The resident approved or rejected the request. */
  | 'decided'
  /** Both sides did not publish within `DIRECT_CALL_CONNECT_TIMEOUT_MS`. */
  | 'connect_timeout'
  /** The call reached `DIRECT_CALL_MAX_DURATION_MS`. */
  | 'max_duration'
  /** The visitor's device or poster was revoked. */
  | 'revoked'
  /** Sofía's call was already gone when the handover was attempted. */
  | 'voice_gone'
  /** The backend is shutting down. */
  | 'shutdown';

/** Ringing/connecting window: both sides must publish within it. */
export const DIRECT_CALL_CONNECT_TIMEOUT_MS = 30_000;
/** Maximum duration of a connected direct call. */
export const DIRECT_CALL_MAX_DURATION_MS = 3 * 60_000;
/**
 * After a direct call that ends WITHOUT a decision, the request stays
 * answerable (and an approval still opens, product rule) only this long from
 * the end of the call (or less, if the request expires first). Then the
 * session closes as TIMEOUT and its request expires: a later answer gets the
 * usual 409 "the request is no longer waiting".
 */
export const DIRECT_CALL_PENDING_DECISION_MS = 2 * 60_000;

/** WebRTC signaling operation: publish own audio or read the other side. */
export type DirectCallSignalingKind = 'whip' | 'whep';

/** `concierge:voice_event` payload for the visitor (`/visitor` or `/hub`). */
export type DirectCallVisitorEvent =
  | {
      type: 'direct_call';
      sessionId: string;
      phase: 'ringing';
      callId: string;
      connectTimeoutMs: number;
      maxDurationMs: number;
      /**
       * The kiosk has entrance cameras the resident may watch during the call:
       * the visitor's screen shows a notice. Never ids or names of cameras.
       */
      entranceCamerasVisible: boolean;
    }
  | {
      type: 'direct_call';
      sessionId: string;
      phase: 'connected';
      callId: string;
      maxDurationMs: number;
      /** Same as in `ringing`. */
      entranceCamerasVisible: boolean;
    }
  | {
      type: 'direct_call';
      sessionId: string;
      phase: 'ended';
      callId: string;
      cause: DirectCallEndCause;
      /**
       * `true` when the request is still waiting for the resident's decision
       * (for at most `pendingDecisionMs`). After an end without decision, a
       * later decision is announced again with `cause: 'decided'` and
       * `requestPending: false`.
       */
      requestPending: boolean;
      /** With `requestPending`: how long the request still waits (ms). */
      pendingDecisionMs?: number;
    };

/** Socket event for residents (root namespace, `sendToUser`). */
export const DIRECT_CALL_RESIDENT_EVENT = 'concierge:direct_call';

/** Payload of `concierge:direct_call` sent to the notified residents. */
export interface DirectCallResidentEvent {
  sessionId: string;
  callId: string;
  phase: 'ringing' | 'connected' | 'ended';
  /** `true` only for the resident who took the call. */
  answeredByYou: boolean;
  cause?: DirectCallEndCause;
  /**
   * With `ended`: the request still waits for a decision for this long (ms,
   * `DIRECT_CALL_PENDING_DECISION_MS` or less); absent when it no longer waits.
   */
  pendingDecisionMs?: number;
}

/** A camera of the entrance the resident may watch during the call. */
export interface DirectCallEntranceCamera {
  id: string;
  name: string;
}

/**
 * What `authorizeEntranceCamera` grants: the camera (from the snapshot taken at
 * the start of the call) and where to re-check that it is still an entrance
 * camera of the visitor's kiosk (`EntranceCamerasService.isStillEntranceCamera`).
 */
export interface DirectCallEntranceCameraGrant {
  camera: DirectCallEntranceCamera;
  organizationId: string;
  /** `Hub.hubId` of the visitor's kiosk (`null`: no kiosk, never any camera). */
  hubId: string | null;
}

/** Response of `POST /concierge/session/:sessionId/direct-call`. */
export interface DirectCallStartResponse {
  sessionId: string;
  callId: string;
  side: 'resident';
  phase: 'ringing';
  connectTimeoutMs: number;
  maxDurationMs: number;
  /**
   * Cameras of the entrance of the visitor's kiosk, in the administrator's
   * order (`Hub.entranceCameraIds`). Empty: no video. Only the resident who
   * took the call can watch them, and only while it lives
   * (`POST .../direct-call/entrance-camera/whep`).
   */
  entranceCameras: DirectCallEntranceCamera[];
}
