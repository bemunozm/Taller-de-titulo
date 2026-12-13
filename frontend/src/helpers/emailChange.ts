import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { formatAtMoment } from '@/helpers/homeFormat'
import { ApiError } from '@/helpers/httpErrors'

/** Textos y reglas del cambio de correo propio. Los mensajes del servidor son los de contracts/account-email-change.json. */

export const EMAIL_CHANGE_MESSAGES = {
  wrongPassword: 'La contraseña no es correcta.',
  noPassword: 'Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.',
  sameEmail: 'La dirección nueva es la misma que tu correo actual.',
  tooManyRequests: 'Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.',
  invalidLink: 'El enlace no es válido o ya venció. Pide el cambio de correo otra vez desde Mi perfil.',
  sessionsNotClosed: 'No pudimos cerrar las demás sesiones abiertas. Cambia tu contraseña para cerrarlas.',
} as const

/** Textos propios de la pantalla (no vienen del servidor). */
export const EMAIL_CHANGE_COPY = {
  /** Sin token en la URL: se recargó la página, se volvió atrás o el enlace llegó cortado. No es un error del servidor. */
  missingLink:
    'Este enlace ya se abrió o está incompleto. Si ya confirmaste el cambio, inicia sesión con la dirección nueva. Si no, pide otro desde Mi perfil.',
  /** Tras un reintento por error de red: la primera respuesta pudo perderse aunque el cambio sí se aplicó. */
  maybeAlreadyConfirmed: 'Si ya confirmaste, inicia sesión con la dirección nueva.',
  otherAccountOpen: 'En este navegador hay otra cuenta abierta. Cierra esa sesión para entrar con la dirección nueva.',
  /** El servidor no envía nada si la dirección ya es de otra cuenta, y no debe revelarlo: nunca se afirma que se envió. */
  pendingHint: 'Si no llega en unos minutos, revisa el correo no deseado o prueba con otra dirección.',
  expired: 'El enlace venció. Puedes pedir el cambio de nuevo.',
  notPending: 'Ese cambio ya no estaba pendiente. Revisa tu correo actual.',
  cancelled: 'Cancelamos el cambio de correo pendiente.',
} as const

const REQUEST_FALLBACK = 'No pudimos enviar el enlace. Inténtalo de nuevo.'

/** Dónde se pinta un error del pedido: bajo la contraseña, bajo el correo nuevo o como aviso del bloque. */
export type EmailChangeErrorTarget = 'password' | 'email' | 'general'

export interface EmailChangeErrorView {
  target: EmailChangeErrorTarget
  message: string
  /** Segundos que el servidor pide esperar (429 con `Retry-After`), o `null` si no los indicó. */
  waitSeconds: number | null
}

const EMAIL_WORD = /correo/i
const PASSWORD_WORD = /contraseña/i
const NEW_EMAIL_FIELDS = new Set(['newEmail', 'email'])
const PASSWORD_FIELDS = new Set(['currentPassword', 'password'])

/** Dónde cae una validación del cuerpo (400 con mensajes en español): por el campo si lo trae, si no por lo que nombra. */
function validationTarget(error: ApiError, message: string): EmailChangeErrorTarget {
  if (error.field !== null) {
    if (NEW_EMAIL_FIELDS.has(error.field)) return 'email'
    if (PASSWORD_FIELDS.has(error.field)) return 'password'
  }
  const mentionsEmail = EMAIL_WORD.test(message)
  const mentionsPassword = PASSWORD_WORD.test(message)
  if (mentionsEmail && !mentionsPassword) return 'email'
  if (mentionsPassword && !mentionsEmail) return 'password'
  return 'general'
}

/**
 * Clasifica el error del pedido. Un 400 del contrato va a su campo; una validación del cuerpo en español va al campo
 * que trae o nombra; una en inglés o que no nombra un campo no se muestra cruda.
 */
export function describeEmailChangeError(error: unknown): EmailChangeErrorView {
  const apiError = error instanceof ApiError ? error : null
  const status = apiError?.status ?? null
  const message = friendlyErrorMessage(error, REQUEST_FALLBACK)
  const waitSeconds = status === 429 ? (apiError?.retryAfterSeconds ?? null) : null
  if (status === 400 && apiError) {
    if (message === EMAIL_CHANGE_MESSAGES.wrongPassword) return { target: 'password', message, waitSeconds }
    if (message === EMAIL_CHANGE_MESSAGES.sameEmail) return { target: 'email', message, waitSeconds }
    if (message === EMAIL_CHANGE_MESSAGES.noPassword) return { target: 'general', message, waitSeconds }
    const target = validationTarget(apiError, message)
    if (target !== 'general' && message !== REQUEST_FALLBACK) return { target, message, waitSeconds }
    return { target: 'general', message: REQUEST_FALLBACK, waitSeconds }
  }
  return { target: 'general', message, waitSeconds }
}

export interface PendingEmailChange {
  /** Dirección nueva enmascarada. */
  email: string
  expiresAt: string
}

interface PendingSource {
  pendingEmail?: string | null
  pendingEmailExpiresAt?: string | null
}

/** El cambio pendiente de la cuenta, o `null` si no hay o ya venció (un pendiente vencido no se muestra). */
export function activePendingEmailChange(source: PendingSource, now: Date): PendingEmailChange | null {
  const { pendingEmail, pendingEmailExpiresAt } = source
  if (!pendingEmail || !pendingEmailExpiresAt) return null
  const expires = Date.parse(pendingEmailExpiresAt)
  if (Number.isNaN(expires) || expires <= now.getTime()) return null
  return { email: pendingEmail, expiresAt: pendingEmailExpiresAt }
}

/** `a las 14:48` si vence hoy (hora de Chile); si no, `el 8 dic a las 14:48`. */
export function formatPendingExpiry(expiresAt: string, now: Date): string {
  return formatAtMoment(expiresAt, now)
}

/** Milisegundos hasta el vencimiento (0 si ya pasó o la fecha no se entiende). */
export function msUntilExpiry(expiresAt: string, now: Date): number {
  const expires = Date.parse(expiresAt)
  return Number.isNaN(expires) ? 0 : Math.max(0, expires - now.getTime())
}
