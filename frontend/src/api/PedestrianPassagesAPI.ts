import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  parsePedestrianPassage,
  parsePedestrianPassagePage,
  parsePedestrianPassageStats,
  type PedestrianDirection,
  type PedestrianPassage,
  type PedestrianPassagePage,
  type PedestrianPassageStats,
} from '@/types/pedestrianPassage'

export type {
  PedestrianDirection,
  PedestrianPassage,
  PedestrianPassageListItem,
  PedestrianPassagePage,
  PedestrianPassageStats,
} from '@/types/pedestrianPassage'

/** Filtros de `GET /pedestrian-passages`: se aplican en el servidor (el listado va paginado y sin foto). */
export interface PedestrianPassageFilters {
  cameraId?: string
  direction?: PedestrianDirection
  /** ISO 8601, inicio del rango (inclusive). */
  from?: string
  /** ISO 8601, fin del rango. */
  to?: string
  /** Por defecto 50 y máximo 100 en el backend (igual que `/anomalies`). */
  limit?: number
  offset?: number
}

/** Rango y filtro de `GET /pedestrian-passages/stats`. */
export interface PedestrianPassageStatsQuery {
  from: string
  to: string
  cameraId?: string
}

/** Pasos del condominio de la sesión (sin foto). Los filtros vacíos no se envían. */
export async function listPedestrianPassages(filters: PedestrianPassageFilters = {}): Promise<PedestrianPassagePage> {
  const params: Record<string, string | number> = {}
  if (filters.cameraId) params.cameraId = filters.cameraId
  if (filters.direction) params.direction = filters.direction
  if (filters.from) params.from = filters.from
  if (filters.to) params.to = filters.to
  if (filters.limit !== undefined) params.limit = filters.limit
  if (filters.offset !== undefined) params.offset = filters.offset
  try {
    const { data } = await api.get<unknown>('/pedestrian-passages', { params })
    return parsePedestrianPassagePage(data)
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el registro de personas', {
      401: 'Tu sesión no permite ver el registro de personas',
      403: 'No tienes permiso para ver el registro de personas',
    })
  }
}

/** Un paso con el flag `hasSnapshot` (`false` si ya se eliminó la foto o no se tomó). */
export async function getPedestrianPassage(id: string): Promise<PedestrianPassage> {
  try {
    const { data } = await api.get<unknown>(`/pedestrian-passages/${encodeURIComponent(id)}`)
    const passage = parsePedestrianPassage(data)
    if (!passage) {
      throw new ApiError('El registro llegó con un formato inesperado', null)
    }
    return passage
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el registro', {
      401: 'Tu sesión no permite ver el registro',
      403: 'No tienes permiso para ver el registro',
      404: 'El registro no existe o no pertenece a tu condominio',
    })
  }
}

/** Entradas y salidas dentro del rango indicado. */
export async function getPedestrianPassageStats(query: PedestrianPassageStatsQuery): Promise<PedestrianPassageStats> {
  const params: Record<string, string> = { from: query.from, to: query.to }
  if (query.cameraId) params.cameraId = query.cameraId
  try {
    const { data } = await api.get<unknown>('/pedestrian-passages/stats', { params })
    const stats = parsePedestrianPassageStats(data)
    if (!stats) {
      throw new ApiError('Los contadores llegaron con un formato inesperado', null)
    }
    return stats
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar los contadores', {
      401: 'Tu sesión no permite ver los contadores',
      403: 'No tienes permiso para ver los contadores',
    })
  }
}
