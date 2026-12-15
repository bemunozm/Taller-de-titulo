const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** ¿Es un UUID? Un id de la URL que no lo es nunca llega al servidor (respondería 400). */
export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

/**
 * Respuestas con las que un registro abierto desde la URL se trata como "no existe": 400 (id mal formado),
 * 403 (fuera del alcance de quien mira) y 404. Reintentar no arregla ninguna.
 */
export function isMissingStatus(status: number | null): boolean {
  return status === 400 || status === 403 || status === 404
}
