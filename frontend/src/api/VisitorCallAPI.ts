import { isAxiosError } from 'axios'
import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import { UnexpectedVisitorResponseError, VISITOR_REQUEST_TIMEOUT_MS, VISITOR_TOKEN_HEADER } from '@/api/VisitorAccessAPI'
import type { DirectCallSignalingKind } from '@/helpers/directCall'

/**
 * Llamada de voz del kiosco virtual (el celular de un visitante): `POST /concierge/voice/sessions`,
 * `.../:sessionId/end` y `POST /concierge/session/:sessionId/status`, siempre con `X-Visitor-Token` y sin cookie.
 * Espejo de `backend/src/digital-concierge/dto/live-voice.dto.ts`. Ni el token ni el SDP se registran.
 */

/** El backend espera a OpenAI hasta 8 s y tiene sus propios límites: el cliente no corta antes que él. */
export const VISITOR_CALL_START_TIMEOUT_MS = 25_000

export interface VisitorCallStartRequest {
  houseNumber: string
  sdpOffer: string
}

export interface VisitorCallStartResponse {
  sessionId: string
  sdpAnswer: string
  maxCallSeconds: number
}

export type VisitorCallEndReason = 'completed' | 'cancelled' | 'timeout'

/** `code` del cuerpo de error cuando un límite rechaza la llamada (`LIVE_VOICE_ERROR_CODES`). */
export const VISITOR_CALL_REJECTION_CODES = [
  'call_already_active',
  'line_busy',
  'house_unavailable',
  'daily_limit_reached',
  'too_many_calls',
] as const

export type VisitorCallRejectionCode = (typeof VISITOR_CALL_REJECTION_CODES)[number]

/** El servidor rechazó la llamada por un límite. La UI elige el texto por `code`, nunca por el mensaje. */
export class VisitorCallRejectedError extends Error {
  readonly code: VisitorCallRejectionCode

  constructor(code: VisitorCallRejectionCode) {
    super(`visitor call rejected: ${code}`)
    this.name = 'VisitorCallRejectedError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function rejectionCodeOf(error: unknown): VisitorCallRejectionCode | null {
  if (!isAxiosError(error)) return null
  const data: unknown = error.response?.data
  const code = isRecord(data) ? data.code : undefined
  return VISITOR_CALL_REJECTION_CODES.find((known) => known === code) ?? null
}

function parseStart(data: unknown): VisitorCallStartResponse {
  if (!isRecord(data)) throw new UnexpectedVisitorResponseError()
  const { sessionId, sdpAnswer, maxCallSeconds } = data
  if (typeof sessionId !== 'string' || sessionId === '' || typeof sdpAnswer !== 'string' || sdpAnswer === '') {
    throw new UnexpectedVisitorResponseError()
  }
  if (typeof maxCallSeconds !== 'number' || !Number.isFinite(maxCallSeconds) || maxCallSeconds <= 0) {
    throw new UnexpectedVisitorResponseError()
  }
  return { sessionId, sdpAnswer, maxCallSeconds }
}

function visitorConfig(visitorToken: string, timeout: number) {
  return { headers: { [VISITOR_TOKEN_HEADER]: visitorToken }, withCredentials: false, timeout }
}

function callPath(sessionId: string): string {
  return `/concierge/voice/sessions/${encodeURIComponent(sessionId)}/end`
}

/**
 * Inicia la llamada: el backend intercambia el SDP y devuelve el answer. Un límite sale como
 * `VisitorCallRejectedError`; lo demás como `ApiError` (401: sesión vencida o afiche rotado).
 */
export async function startVisitorCall(visitorToken: string, request: VisitorCallStartRequest): Promise<VisitorCallStartResponse> {
  try {
    const { data } = await api.post<unknown>(
      '/concierge/voice/sessions',
      { houseNumber: request.houseNumber, sdpOffer: request.sdpOffer },
      visitorConfig(visitorToken, VISITOR_CALL_START_TIMEOUT_MS),
    )
    return parseStart(data)
  } catch (error) {
    if (error instanceof UnexpectedVisitorResponseError) throw error
    const code = rejectionCodeOf(error)
    if (code !== null) throw new VisitorCallRejectedError(code)
    throw toApiError(error, 'No pudimos iniciar la llamada.')
  }
}

/** Termina la llamada (204, idempotente). */
export async function endVisitorCall(visitorToken: string, sessionId: string, reason: VisitorCallEndReason): Promise<void> {
  try {
    await api.post<unknown>(callPath(sessionId), { reason }, visitorConfig(visitorToken, VISITOR_REQUEST_TIMEOUT_MS))
  } catch (error) {
    throw toApiError(error, 'No pudimos terminar la llamada.')
  }
}

/** Estado de la llamada propia (respaldo del socket). El cuerpo se interpreta con `interpretKioskSessionStatus`. */
export async function fetchVisitorCallStatus(visitorToken: string, sessionId: string): Promise<unknown> {
  try {
    const { data } = await api.post<unknown>(
      `/concierge/session/${encodeURIComponent(sessionId)}/status`,
      undefined,
      visitorConfig(visitorToken, VISITOR_REQUEST_TIMEOUT_MS),
    )
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos consultar la llamada.')
  }
}

/**
 * Termina la llamada mientras la página se cierra o recarga (`pagehide`). `sendBeacon` no admite cabeceras y la
 * identidad va en `X-Visitor-Token`, así que se usa `fetch` con `keepalive`, que el navegador completa aunque
 * la página ya no exista. Mejor esfuerzo: si falla, el backend corta la llamada al perder el par WebRTC.
 */
export function endVisitorCallOnUnload(visitorToken: string, sessionId: string): void {
  const base: unknown = import.meta.env.VITE_API_URL
  if (typeof base !== 'string' || base.trim() === '' || typeof fetch !== 'function') return
  try {
    void fetch(`${base.trim().replace(/\/+$/, '')}${callPath(sessionId)}`, {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', [VISITOR_TOKEN_HEADER]: visitorToken },
      body: JSON.stringify({ reason: 'cancelled' satisfies VisitorCallEndReason }),
    }).catch(() => undefined)
  } catch {
    // La página se está cerrando: no hay a quién avisarle.
  }
}

// ------------------------------------------------------------ llamada directa con el residente (§17)

/** WHIP/WHEP pasan por el backend hasta MediaMTX: algo más que su propio plazo. */
export const VISITOR_DIRECT_CALL_SIGNALING_TIMEOUT_MS = 15_000

function directCallPath(sessionId: string, action: string): string {
  return `/concierge/session/${encodeURIComponent(sessionId)}/direct-call/${action}`
}

/**
 * WHIP (publicar el micrófono) o WHEP (escuchar al residente) del celular de la visita. Devuelve el answer SDP;
 * `409 { code: 'peer_not_ready' }` sale como `ApiError` con ese `code` (el transporte reintenta).
 */
export async function signalVisitorDirectCall(
  visitorToken: string,
  sessionId: string,
  kind: DirectCallSignalingKind,
  callId: string,
  offer: string,
): Promise<string> {
  try {
    const { data } = await api.post<unknown>(
      directCallPath(sessionId, kind),
      { callId, offer },
      visitorConfig(visitorToken, VISITOR_DIRECT_CALL_SIGNALING_TIMEOUT_MS),
    )
    const answer = isRecord(data) ? data.answer : undefined
    if (typeof answer !== 'string' || !answer.startsWith('v=0')) throw new UnexpectedVisitorResponseError()
    return answer
  } catch (error) {
    if (error instanceof UnexpectedVisitorResponseError) throw error
    throw toApiError(error, 'No pudimos conectar con el residente.')
  }
}

/** Cuelga SOLO la conversación con el residente (idempotente); la solicitud sigue esperando su decisión. */
export async function endVisitorDirectCall(visitorToken: string, sessionId: string): Promise<void> {
  try {
    await api.post<unknown>(directCallPath(sessionId, 'end'), undefined, visitorConfig(visitorToken, VISITOR_REQUEST_TIMEOUT_MS))
  } catch (error) {
    throw toApiError(error, 'No pudimos colgar la llamada con el residente.')
  }
}
