import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import {
  vehicleCrossingExportSchema,
  vehicleCrossingPageSchema,
  type CrossingReadBy,
  type VehicleCrossingItem,
  type VehicleCrossingPage,
} from '@/types/vehicleCrossing'

/** Filtros de `GET /detections/vehicle-crossings` (contracts/vehicle-crossings.json, sección `list`). */
export interface VehicleCrossingFilters {
  readBy?: CrossingReadBy
  /** `true` pide solo los cruces de la cámara que cuenta el acceso (lo que muestra Trazabilidad). */
  counted?: boolean
  cameraId?: string
  /** ISO 8601 con zona, inicio del rango (inclusive). */
  from?: string
  /** ISO 8601 con zona, fin del rango. */
  to?: string
  /** 1 a 100 (por defecto 50 en el backend). */
  limit?: number
  offset?: number
}

/** Tope de filas de una exportación: el mismo de los intentos. */
const EXPORT_CROSSINGS_CAP = 5000

/**
 * Cruces del condominio, del más nuevo al más antiguo: `{ items, total }`. Quien no ve toda la
 * trazabilidad recibe una página vacía (el backend lo resuelve; la vista ni siquiera consulta).
 */
export async function listVehicleCrossings(filters: VehicleCrossingFilters = {}): Promise<VehicleCrossingPage> {
  const params: Record<string, string | number | boolean> = {}
  if (filters.readBy) params.readBy = filters.readBy
  if (filters.counted !== undefined) params.counted = filters.counted
  if (filters.cameraId) params.cameraId = filters.cameraId
  if (filters.from) params.from = filters.from
  if (filters.to) params.to = filters.to
  if (filters.limit !== undefined) params.limit = filters.limit
  if (filters.offset !== undefined) params.offset = filters.offset
  try {
    const { data } = await api.get<unknown>('/detections/vehicle-crossings', { params })
    const parsed = vehicleCrossingPageSchema.safeParse(data)
    if (!parsed.success) throw new Error('Los cruces llegaron con un formato inesperado.')
    return parsed.data
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar los vehículos sin patente', {
      401: 'Tu sesión no permite ver los vehículos sin patente',
      403: 'No tienes permiso para ver los vehículos sin patente',
    })
  }
}

/**
 * Exportación: `GET /detections/vehicle-crossings/export` (mismos filtros que la lista, sin paginar; tope de 5.000
 * del servidor, que la audita). Responde `{ items }` con el mismo item de la lista.
 */
export async function listAllVehicleCrossings(
  filters: Omit<VehicleCrossingFilters, 'limit' | 'offset'>,
): Promise<{ items: VehicleCrossingItem[]; total: number; truncated: boolean }> {
  const params: Record<string, string | boolean> = {}
  if (filters.readBy) params.readBy = filters.readBy
  if (filters.counted !== undefined) params.counted = filters.counted
  if (filters.cameraId) params.cameraId = filters.cameraId
  if (filters.from) params.from = filters.from
  if (filters.to) params.to = filters.to
  try {
    const { data } = await api.get<unknown>('/detections/vehicle-crossings/export', { params })
    const parsed = vehicleCrossingExportSchema.safeParse(data)
    if (!parsed.success) throw new Error('La exportación llegó con un formato inesperado.')
    const items = parsed.data.items
    // El servidor corta en el tope: llegar justo a él significa que pudo haber más.
    return { items, total: items.length, truncated: items.length >= EXPORT_CROSSINGS_CAP }
  } catch (error) {
    throw toApiError(error, 'No se pudieron exportar los vehículos sin patente', {
      403: 'No tienes permiso para exportar los vehículos sin patente',
    })
  }
}
