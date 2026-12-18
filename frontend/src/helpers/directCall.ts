/**
 * Direct audio call between the visitor and a resident (docs/modulos/kiosco-voz-gpt-live.md §17).
 * Mirror of `backend/src/digital-concierge/direct-call/direct-call.types.ts`. Pure module: the resident app, the
 * fixed kiosk and the visitor's phone share it without pulling each other's APIs.
 */

/** Why a direct call ended (`DirectCallEndCause`). */
export const DIRECT_CALL_END_CAUSES = [
  'resident_hangup',
  'visitor_hangup',
  'visitor_left',
  'decided',
  'connect_timeout',
  'max_duration',
  'revoked',
  'voice_gone',
  'shutdown',
] as const

export type DirectCallEndCause = (typeof DIRECT_CALL_END_CAUSES)[number]

/** Phases the clients see (the backend's `requested` is only a flag on the request). */
export type DirectCallLivePhase = 'ringing' | 'connected' | 'ended'

/** WebRTC signaling: publish own microphone (WHIP) or listen to the other side (WHEP). */
export type DirectCallSignalingKind = 'whip' | 'whep'

/** Defaults of the backend (`DIRECT_CALL_CONNECT_TIMEOUT_MS`, `DIRECT_CALL_MAX_DURATION_MS`). */
export const DIRECT_CALL_CONNECT_TIMEOUT_MS = 30_000
export const DIRECT_CALL_MAX_DURATION_MS = 3 * 60_000
/**
 * After an end without decision the request stays answerable this long at most (backend
 * `DIRECT_CALL_PENDING_DECISION_MS`); then it expires.
 */
export const DIRECT_CALL_PENDING_DECISION_MS = 2 * 60_000

/** Defensive caps for values that come from the server. */
const MAX_CONNECT_TIMEOUT_MS = 120_000
const MAX_DURATION_CAP_MS = 15 * 60_000
const MAX_CALL_ID_LENGTH = 64
const MAX_PENDING_DECISION_MS = 15 * 60_000

/** Socket event for residents (root namespace). */
export const DIRECT_CALL_RESIDENT_EVENT = 'concierge:direct_call'

/** `code` of the direct-call 409s (backend `DIRECT_CALL_ERROR_CODES`). The UI switches on it, never on the message. */
export const DIRECT_CALL_ERROR_CODES = {
  /** "Hablar": the session already had its direct call (another resident, or this one already talked). */
  DIRECT_CALL_TAKEN: 'direct_call_taken',
  /** "Hablar": the visitor is no longer on the voice call. */
  VISITOR_GONE: 'visitor_gone',
  /** "Hablar": the request no longer waits for an answer. */
  REQUEST_NOT_WAITING: 'request_not_waiting',
  /** WHEP: the other side (or this one) has not published yet; retry. */
  PEER_NOT_READY: 'peer_not_ready',
} as const

export type DirectCallErrorCode = (typeof DIRECT_CALL_ERROR_CODES)[keyof typeof DIRECT_CALL_ERROR_CODES]

/** `409 { code: 'peer_not_ready' }` of WHEP while the other side has not published yet. */
export const DIRECT_CALL_PEER_NOT_READY = DIRECT_CALL_ERROR_CODES.PEER_NOT_READY

/** `concierge:voice_event` of type `direct_call` (visitor side: `/hub` or `/visitor`). */
export type DirectCallVisitorEvent =
  | {
      type: 'direct_call'
      sessionId: string
      phase: 'ringing'
      callId: string
      connectTimeoutMs: number
      maxDurationMs: number
      /**
       * The kiosk has entrance cameras the resident may watch during the call: the visitor's screen shows a notice.
       * Never camera ids or names. Absent or invalid: `false`.
       */
      entranceCamerasVisible: boolean
    }
  | { type: 'direct_call'; sessionId: string; phase: 'connected'; callId: string; maxDurationMs: number; entranceCamerasVisible: boolean }
  | {
      type: 'direct_call'
      sessionId: string
      phase: 'ended'
      callId: string
      cause: DirectCallEndCause
      /** `true`: the request still waits for the resident's decision (for `pendingDecisionMs` at most). */
      requestPending: boolean
      /** With `requestPending`: how long the request still waits (ms). */
      pendingDecisionMs?: number
    }

/** `concierge:direct_call` payload sent to each notified resident. */
export interface DirectCallResidentEvent {
  sessionId: string
  callId: string
  phase: DirectCallLivePhase
  /** `true` only for the resident who took the call. */
  answeredByYou: boolean
  cause?: DirectCallEndCause
  /** With `ended` and the request still waiting: how long it waits (ms). */
  pendingDecisionMs?: number
}

/** `POST /concierge/session/:sessionId/direct-call` (resident). */
/** A camera of the visitor's entrance the answering resident can watch during the call (`DirectCallEntranceCamera`). */
export interface DirectCallEntranceCamera {
  id: string
  name: string
}

/** Most entrance cameras a kiosk can list (backend's `MAX_ENTRANCE_CAMERAS`). */
export const MAX_ENTRANCE_CAMERAS = 6

export interface DirectCallStartResponse {
  sessionId: string
  callId: string
  side: 'resident'
  phase: 'ringing'
  connectTimeoutMs: number
  maxDurationMs: number
  /** In the administrator's order; empty = no video during the call. */
  entranceCameras: DirectCallEntranceCamera[]
}

/** Answer of `POST .../direct-call/entrance-camera/whep`. */
export interface DirectCallCameraAnswer {
  answer: string
  quality: 'main' | 'sub'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

const MAX_CAMERA_ID_LENGTH = 64
const MAX_CAMERA_NAME_LENGTH = 120

/**
 * `entranceCameras` of the start response: only well-formed entries, without repeats, at most
 * `MAX_ENTRANCE_CAMERAS`. Absent (older backend) or malformed: no cameras, never an error (the call is about audio).
 */
export function parseEntranceCameras(value: unknown): DirectCallEntranceCamera[] {
  if (!Array.isArray(value)) return []
  const cameras: DirectCallEntranceCamera[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const { id, name } = entry
    if (typeof id !== 'string' || id === '' || id.length > MAX_CAMERA_ID_LENGTH || seen.has(id)) continue
    if (typeof name !== 'string') continue
    seen.add(id)
    cameras.push({ id, name: name.trim().slice(0, MAX_CAMERA_NAME_LENGTH) || 'Cámara' })
    if (cameras.length === MAX_ENTRANCE_CAMERAS) break
  }
  return cameras
}

function readCallId(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value.length <= MAX_CALL_ID_LENGTH ? value : null
}

function readDuration(value: unknown, cap: number, fallback: number): number {
  return readOptionalDuration(value, cap) ?? fallback
}

function readOptionalDuration(value: unknown, cap: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= cap ? value : null
}

export function isDirectCallEndCause(value: unknown): value is DirectCallEndCause {
  return typeof value === 'string' && (DIRECT_CALL_END_CAUSES as readonly string[]).includes(value)
}

/**
 * Validates the `direct_call` variant of `concierge:voice_event` (the caller already checked `type` and
 * `sessionId`). `null` when it does not meet the contract.
 */
export function parseDirectCallVisitorEvent(event: Record<string, unknown>, sessionId: string): DirectCallVisitorEvent | null {
  const callId = readCallId(event.callId)
  if (callId === null) return null
  switch (event.phase) {
    case 'ringing':
      return {
        type: 'direct_call',
        sessionId,
        phase: 'ringing',
        callId,
        connectTimeoutMs: readDuration(event.connectTimeoutMs, MAX_CONNECT_TIMEOUT_MS, DIRECT_CALL_CONNECT_TIMEOUT_MS),
        maxDurationMs: readDuration(event.maxDurationMs, MAX_DURATION_CAP_MS, DIRECT_CALL_MAX_DURATION_MS),
        entranceCamerasVisible: event.entranceCamerasVisible === true,
      }
    case 'connected':
      return {
        type: 'direct_call',
        sessionId,
        phase: 'connected',
        callId,
        maxDurationMs: readDuration(event.maxDurationMs, MAX_DURATION_CAP_MS, DIRECT_CALL_MAX_DURATION_MS),
        entranceCamerasVisible: event.entranceCamerasVisible === true,
      }
    case 'ended': {
      if (!isDirectCallEndCause(event.cause) || typeof event.requestPending !== 'boolean') return null
      const pendingDecisionMs = readOptionalDuration(event.pendingDecisionMs, MAX_PENDING_DECISION_MS)
      return {
        type: 'direct_call',
        sessionId,
        phase: 'ended',
        callId,
        cause: event.cause,
        requestPending: event.requestPending,
        ...(event.requestPending && pendingDecisionMs !== null ? { pendingDecisionMs } : {}),
      }
    }
    default:
      return null
  }
}

/** Validates `concierge:direct_call` for residents; `null` when it does not meet the contract. */
export function parseDirectCallResidentEvent(payload: unknown): DirectCallResidentEvent | null {
  if (!isRecord(payload)) return null
  const { sessionId, phase, answeredByYou, cause } = payload
  const pendingDecisionMs = phase === 'ended' ? readOptionalDuration(payload.pendingDecisionMs, MAX_PENDING_DECISION_MS) : null
  const callId = readCallId(payload.callId)
  if (typeof sessionId !== 'string' || sessionId === '' || callId === null || typeof answeredByYou !== 'boolean') return null
  if (phase !== 'ringing' && phase !== 'connected' && phase !== 'ended') return null
  return {
    sessionId,
    callId,
    phase,
    answeredByYou,
    ...(isDirectCallEndCause(cause) ? { cause } : {}),
    ...(pendingDecisionMs !== null ? { pendingDecisionMs } : {}),
  }
}

/** Is it one of the stable `code`s of a direct-call 409? */
export function isDirectCallErrorCode(value: unknown): value is DirectCallErrorCode {
  return typeof value === 'string' && (Object.values(DIRECT_CALL_ERROR_CODES) as string[]).includes(value)
}

/** Validates the start response; `null` when it does not meet the contract. */
export function parseDirectCallStartResponse(data: unknown): DirectCallStartResponse | null {
  if (!isRecord(data)) return null
  const callId = readCallId(data.callId)
  if (typeof data.sessionId !== 'string' || data.sessionId === '' || callId === null) return null
  return {
    sessionId: data.sessionId,
    callId,
    side: 'resident',
    phase: 'ringing',
    connectTimeoutMs: readDuration(data.connectTimeoutMs, MAX_CONNECT_TIMEOUT_MS, DIRECT_CALL_CONNECT_TIMEOUT_MS),
    maxDurationMs: readDuration(data.maxDurationMs, MAX_DURATION_CAP_MS, DIRECT_CALL_MAX_DURATION_MS),
    entranceCameras: parseEntranceCameras(data.entranceCameras),
  }
}

/** `mm:ss` of a call duration. */
export function formatCallDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}
