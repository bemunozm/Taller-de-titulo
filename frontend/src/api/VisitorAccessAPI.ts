import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import type { KioskQrAccess, KioskQrDenialReason, KioskQrRedeemResult } from '@/api/ConciergeAPI'

/**
 * Llamadas públicas del kiosco virtual (el celular de un visitante, sin cuenta ni cookie):
 * `POST /concierge/visitor/sessions` y `POST /concierge/qr/redeem` con `X-Visitor-Token`.
 * Ni el token de acceso ni el de sesión ni el código se registran en ningún lado.
 */

export const VISITOR_TOKEN_HEADER = 'X-Visitor-Token'
/** Sin red, el visitante no espera más que esto. */
export const VISITOR_REQUEST_TIMEOUT_MS = 10_000

export interface VisitorSession {
  visitorToken: string
  /** ISO 8601, hora del servidor. */
  expiresAt: string
  condominium: { name: string }
  /** `true` si se renovó una sesión vigente y conserva la identidad del celular (misma llamada, misma sala). */
  renewed?: boolean
}

/** Un 2xx con un cuerpo que no cumple el contrato. */
export class UnexpectedVisitorResponseError extends Error {
  constructor() {
    super('Respuesta inesperada del servidor.')
    this.name = 'UnexpectedVisitorResponseError'
  }
}

const DENIAL_REASONS: readonly string[] = ['invalid', 'not_yet_valid', 'expired', 'already_inside', 'no_uses_left', 'host_inactive']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseSession(data: unknown): VisitorSession {
  if (!isRecord(data) || !isRecord(data.condominium)) throw new UnexpectedVisitorResponseError()
  const { visitorToken, expiresAt, condominium } = data
  const { name } = condominium
  if (typeof visitorToken !== 'string' || visitorToken === '' || typeof expiresAt !== 'string' || typeof name !== 'string') {
    throw new UnexpectedVisitorResponseError()
  }
  if (Number.isNaN(Date.parse(expiresAt))) throw new UnexpectedVisitorResponseError()
  return { visitorToken, expiresAt, condominium: { name }, renewed: data.renewed === true }
}

function parseRedeem(data: unknown): KioskQrRedeemResult {
  if (!isRecord(data)) throw new UnexpectedVisitorResponseError()
  const { status, access, doorOpened, reason, retryAfterSeconds } = data
  if (status === 'granted' && (access === 'pedestrian' || access === 'vehicular') && typeof doorOpened === 'boolean') {
    return { status: 'granted', access: access as KioskQrAccess, doorOpened }
  }
  if (status === 'denied' && reason === 'too_many_attempts' && typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0) {
    return { status: 'denied', reason: 'too_many_attempts', retryAfterSeconds }
  }
  if (status === 'denied' && typeof reason === 'string' && DENIAL_REASONS.includes(reason)) {
    return { status: 'denied', reason: reason as KioskQrDenialReason }
  }
  throw new UnexpectedVisitorResponseError()
}

/**
 * Abre la sesión del celular con el token del QR impreso. Con `currentToken` (la sesión VIGENTE) la renueva
 * conservando la identidad del celular. Los errores salen como `ApiError` (404: afiche sin vigencia).
 */
export async function openVisitorSession(accessToken: string, currentToken?: string): Promise<VisitorSession> {
  try {
    const { data } = await api.post<unknown>(
      '/concierge/visitor/sessions',
      { accessToken },
      currentToken
        ? { headers: { [VISITOR_TOKEN_HEADER]: currentToken }, withCredentials: false, timeout: VISITOR_REQUEST_TIMEOUT_MS }
        : { withCredentials: false, timeout: VISITOR_REQUEST_TIMEOUT_MS },
    )
    return parseSession(data)
  } catch (error) {
    if (error instanceof UnexpectedVisitorResponseError) throw error
    throw toApiError(error, 'No pudimos abrir tu sesión.')
  }
}

/** Canjea el código de una visita con la sesión del visitante. Un 401 es una sesión vencida o un afiche rotado. */
export async function redeemVisitorCode(visitorToken: string, code: string): Promise<KioskQrRedeemResult> {
  try {
    const { data } = await api.post<unknown>(
      '/concierge/qr/redeem',
      { qrCode: code, source: 'typed' },
      { headers: { [VISITOR_TOKEN_HEADER]: visitorToken }, withCredentials: false, timeout: VISITOR_REQUEST_TIMEOUT_MS },
    )
    return parseRedeem(data)
  } catch (error) {
    if (error instanceof UnexpectedVisitorResponseError) throw error
    throw toApiError(error, 'No pudimos validar tu código.')
  }
}
