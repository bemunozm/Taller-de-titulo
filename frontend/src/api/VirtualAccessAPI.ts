import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'

/** Estado del acceso por QR del condominio (`/concierge/virtual-access`). */
export interface VirtualAccessStatus {
  enabled: boolean
  /** Nombre del condominio, tal como lo ve el visitante y como va en el afiche. */
  condominiumName: string
  /** Token que codifica el QR del afiche; `null` si está desactivado. */
  accessToken: string | null
  createdAt: string | null
  rotatedAt: string | null
}

export class UnexpectedVirtualAccessResponseError extends Error {
  constructor() {
    super('Respuesta inesperada del servidor.')
    this.name = 'UnexpectedVirtualAccessResponseError'
  }
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null
  return typeof value === 'string' ? value : undefined
}

function parseStatus(data: unknown): VirtualAccessStatus {
  if (typeof data !== 'object' || data === null) throw new UnexpectedVirtualAccessResponseError()
  const { enabled, condominiumName, accessToken, createdAt, rotatedAt } = data as Record<string, unknown>
  const token = nullableString(accessToken)
  const created = nullableString(createdAt)
  const rotated = nullableString(rotatedAt)
  if (typeof enabled !== 'boolean' || typeof condominiumName !== 'string' || token === undefined || created === undefined || rotated === undefined) {
    throw new UnexpectedVirtualAccessResponseError()
  }
  // Un acceso activo sin token no se puede imprimir: se trata como respuesta inválida.
  if (enabled && (token === null || token === '')) throw new UnexpectedVirtualAccessResponseError()
  return { enabled, condominiumName, accessToken: token, createdAt: created, rotatedAt: rotated }
}

async function request(method: 'get' | 'post', path: string, failure: string): Promise<VirtualAccessStatus> {
  try {
    const { data } = await api.request<unknown>({ method, url: `/concierge/virtual-access${path}` })
    return parseStatus(data)
  } catch (error) {
    if (error instanceof UnexpectedVirtualAccessResponseError) throw error
    throw toApiError(error, failure, { 403: 'No tienes permiso para gestionar el acceso por QR.' })
  }
}

export function getVirtualAccess(): Promise<VirtualAccessStatus> {
  return request('get', '', 'No pudimos cargar el acceso por QR.')
}

/** Crea el acceso o lo reactiva con un token nuevo (idempotente). */
export function enableVirtualAccess(): Promise<VirtualAccessStatus> {
  return request('post', '/enable', 'No pudimos activar el acceso por QR.')
}

/** Token nuevo: el afiche impreso anterior y las sesiones vigentes dejan de servir. */
export function rotateVirtualAccess(): Promise<VirtualAccessStatus> {
  return request('post', '/rotate', 'No pudimos generar el afiche nuevo.')
}

/** Desactiva el acceso: el afiche impreso deja de funcionar. */
export function disableVirtualAccess(): Promise<VirtualAccessStatus> {
  return request('post', '/disable', 'No pudimos desactivar el acceso por QR.')
}
