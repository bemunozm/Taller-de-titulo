import { getApiErrorStatus } from '@/helpers/httpErrors'

/** Cabecera con la que el backend reconoce un reintento de la misma creación. */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key'

const UUID_BYTES = 16

function hex(byte: number): string {
  return byte.toString(16).padStart(2, '0')
}

/**
 * UUID v4 para una `Idempotency-Key`. `crypto.randomUUID` solo existe en contextos
 * seguros (HTTPS o localhost): fuera de ellos se arma desde `getRandomValues`.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = crypto.getRandomValues(new Uint8Array(UUID_BYTES))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const parts = Array.from(bytes, hex)
  return [
    parts.slice(0, 4).join(''),
    parts.slice(4, 6).join(''),
    parts.slice(6, 8).join(''),
    parts.slice(8, 10).join(''),
    parts.slice(10).join(''),
  ].join('-')
}

/** Config de axios con la clave; sin clave, ninguna cabecera (el servidor la trata como opcional). */
export function idempotencyConfig(idempotencyKey?: string): { headers: Record<string, string> } | undefined {
  return idempotencyKey ? { headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } } : undefined
}

/** 409 del servidor cuando la creación ya se procesó pero el registro fue eliminado o la persona ya no lo ve. */
export const IDEMPOTENCY_RECORD_DELETED_MESSAGE = 'Esta solicitud ya se procesó y el registro fue eliminado.'
/** 409 del servidor cuando la clave se repite pasadas 24 horas. */
export const IDEMPOTENCY_EXPIRED_MESSAGE = 'Esta solicitud ya se procesó.'

/**
 * `true` si el error es un 409 de idempotencia (la creación ya se procesó) y no otro conflicto, como una
 * patente repetida. El backend no manda un código aparte: se distingue por el mensaje.
 */
export function isIdempotencyConflict(error: unknown): boolean {
  return (
    getApiErrorStatus(error) === 409 &&
    error instanceof Error &&
    (error.message === IDEMPOTENCY_RECORD_DELETED_MESSAGE || error.message === IDEMPOTENCY_EXPIRED_MESSAGE)
  )
}
