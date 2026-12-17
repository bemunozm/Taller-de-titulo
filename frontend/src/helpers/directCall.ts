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

/** Defensive caps for values that come from the server. */
const MAX_CONNECT_TIMEOUT_MS = 120_000
const MAX_DURATION_CAP_MS = 15 * 60_000
const MAX_CALL_ID_LENGTH = 64

/** Socket event for residents (root namespace). */
export const DIRECT_CALL_RESIDENT_EVENT = 'concierge:direct_call'

/** `409 { code: 'peer_not_ready' }` of WHEP while the other side has not published yet. */
export const DIRECT_CALL_PEER_NOT_READY = 'peer_not_ready'

/** `concierge:voice_event` of type `direct_call` (visitor side: `/hub` or `/visitor`). */
export type DirectCallVisitorEvent =
  | {
      type: 'direct_call'
      sessionId: string
      phase: 'ringing'
      callId: string
      connectTimeoutMs: number
      maxDurationMs: number
    }
  | { type: 'direct_call'; sessionId: string; phase: 'connected'; callId: string; maxDurationMs: number }
  | {
      type: 'direct_call'
      sessionId: string
      phase: 'ended'
      callId: string
      cause: DirectCallEndCause
      /** `true`: the request still waits for the resident's decision. */
      requestPending: boolean
    }

/** `concierge:direct_call` payload sent to each notified resident. */
export interface DirectCallResidentEvent {
  sessionId: string
  callId: string
  phase: DirectCallLivePhase
  /** `true` only for the resident who took the call. */
  answeredByYou: boolean
  cause?: DirectCallEndCause
}

/** `POST /concierge/session/:sessionId/direct-call` (resident). */
export interface DirectCallStartResponse {
  sessionId: string
  callId: string
  side: 'resident'
  phase: 'ringing'
  connectTimeoutMs: number
  maxDurationMs: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readCallId(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value.length <= MAX_CALL_ID_LENGTH ? value : null
}

function readDuration(value: unknown, cap: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= cap ? value : fallback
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
      }
    case 'connected':
      return {
        type: 'direct_call',
        sessionId,
        phase: 'connected',
        callId,
        maxDurationMs: readDuration(event.maxDurationMs, MAX_DURATION_CAP_MS, DIRECT_CALL_MAX_DURATION_MS),
      }
    case 'ended':
      if (!isDirectCallEndCause(event.cause) || typeof event.requestPending !== 'boolean') return null
      return { type: 'direct_call', sessionId, phase: 'ended', callId, cause: event.cause, requestPending: event.requestPending }
    default:
      return null
  }
}

/** Validates `concierge:direct_call` for residents; `null` when it does not meet the contract. */
export function parseDirectCallResidentEvent(payload: unknown): DirectCallResidentEvent | null {
  if (!isRecord(payload)) return null
  const { sessionId, phase, answeredByYou, cause } = payload
  const callId = readCallId(payload.callId)
  if (typeof sessionId !== 'string' || sessionId === '' || callId === null || typeof answeredByYou !== 'boolean') return null
  if (phase !== 'ringing' && phase !== 'connected' && phase !== 'ended') return null
  return {
    sessionId,
    callId,
    phase,
    answeredByYou,
    ...(isDirectCallEndCause(cause) ? { cause } : {}),
  }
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
  }
}

/** `mm:ss` of a call duration. */
export function formatCallDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}
