import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  emailChangeCancelledSchema,
  emailChangeConfirmedSchema,
  emailChangeRequestedSchema,
  type EmailChangeCancelled,
  type EmailChangeConfirmed,
  type EmailChangeRequestForm,
  type EmailChangeRequested,
} from '@/types/emailChange'

/** Cambio del correo propio (contracts/account-email-change.json). Los mensajes del servidor ya vienen en español. */

const UNEXPECTED_RESPONSE = 'No pudimos leer la respuesta del servidor. Inténtalo de nuevo.'

function parseOrThrow<T>(parsed: { success: true; data: T } | { success: false }): T {
  if (!parsed.success) throw new ApiError(UNEXPECTED_RESPONSE, null)
  return parsed.data
}

/**
 * Pide cambiar el correo: guarda la dirección nueva como pendiente y le manda un enlace. El correo de la cuenta no
 * cambia hasta que se abre. 400: contraseña incorrecta, cuenta sin contraseña o misma dirección; 429: límite.
 */
export async function requestEmailChange(form: EmailChangeRequestForm): Promise<EmailChangeRequested> {
  try {
    const { data } = await api.post<unknown>('/auth/email-change', form)
    return parseOrThrow(emailChangeRequestedSchema.safeParse(data))
  } catch (error) {
    throw toApiError(error, 'No pudimos enviar el enlace. Inténtalo de nuevo.', {}, { keepRateLimitMessage: true })
  }
}

/** Cancela el cambio pendiente (idempotente: `cancelled` es false si no había nada). */
export async function cancelEmailChange(): Promise<EmailChangeCancelled> {
  try {
    const { data } = await api.delete<unknown>('/auth/email-change')
    return parseOrThrow(emailChangeCancelledSchema.safeParse(data))
  } catch (error) {
    throw toApiError(error, 'No pudimos cancelar el cambio de correo. Inténtalo de nuevo.')
  }
}

/**
 * Confirma con el token del enlace (público, de un solo uso). Un único 400 genérico cubre el enlace inexistente,
 * usado, vencido, reemplazado o cancelado: el servidor no los distingue y la pantalla tampoco.
 */
export async function confirmEmailChange(token: string): Promise<EmailChangeConfirmed> {
  try {
    const { data } = await api.post<unknown>('/auth/email-change/confirm', { token })
    return parseOrThrow(emailChangeConfirmedSchema.safeParse(data))
  } catch (error) {
    throw toApiError(error, 'No pudimos confirmar el cambio de correo. Revisa tu conexión e inténtalo de nuevo.')
  }
}
