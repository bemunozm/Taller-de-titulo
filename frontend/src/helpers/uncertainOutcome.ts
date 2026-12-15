import { isAxiosError } from 'axios'
import { ApiError } from '@/helpers/httpErrors'

/** Mensaje cuando una creación falló sin que sepamos si el servidor llegó a guardarla. */
export const UNCERTAIN_SAVE_MESSAGE = 'No pudimos confirmar si se guardó. Revisa tu lista antes de volver a intentarlo.'

// Puerta de enlace o servicio caído: el proxy respondió, pero la petición pudo haber llegado al backend.
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504])

function isGatewayStatus(status: number | null | undefined): boolean {
  return typeof status === 'number' && GATEWAY_STATUSES.has(status)
}

/**
 * `true` si no sabemos si la creación se guardó: una petición HTTP sin respuesta
 * (red caída, timeout, conexión cortada) o una respuesta de puerta de enlace
 * (502, 503, 504). Un 4xx o un 500 con respuesta del servidor es un resultado
 * conocido, y un `ApiError` con `status` nulo que no viene de una petición sin
 * respuesta (p. ej. un error de validación local) tampoco es incierto.
 */
export function isOutcomeUncertain(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.networkFailure || isGatewayStatus(error.status)
  }
  if (isAxiosError(error)) {
    return error.response === undefined || isGatewayStatus(error.response.status)
  }
  return false
}
