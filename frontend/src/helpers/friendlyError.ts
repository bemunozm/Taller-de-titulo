import { ApiError } from '@/helpers/httpErrors'

/** Textos técnicos que un servidor devuelve por defecto (en inglés): nunca se le muestran a una persona. */
const GENERIC_HTTP_TEXT = /^(internal server error|bad gateway|service unavailable|gateway timeout|forbidden( resource)?|unauthorized|not found|bad request|conflict|request failed|network error|timeout|error)\b/i

/**
 * Mensaje de error para pintar en pantalla: el de la capa de la aplicación (ya en español) si lo trae, y
 * `fallback` si el error no tiene uno propio (un "Internal server error" crudo del servidor, un error de red o algo
 * que no es una `ApiError`).
 */
export function friendlyErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback
  const message = error.message.trim()
  if (message === '' || GENERIC_HTTP_TEXT.test(message)) return fallback
  return message
}
