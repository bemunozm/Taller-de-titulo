import api from '@/lib/axios'
import { isAxiosError } from 'axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  parseAnomalyEvent,
  parseAnomalyListPage,
  type AnomalyEvent,
  type AnomalyListPage,
  type AnomalyStatus,
} from '@/types/anomaly'
import { parseAttemptPassage, type AttemptPassage } from '@/types/passage'

export { parseAttemptPassage, PASSAGE_DIRECTIONS, PASSAGE_DIRECTION_SOURCES } from '@/types/passage'
export type { AttemptPassage, PassageSighting } from '@/types/passage'
export type { AnomalyEvent, AnomalyListItem, AnomalyListPage, AnomalyStatus } from '@/types/anomaly'

/** Metadatos libres del worker LPR (las imágenes ya no viajan aquí: ver `hasCrop`/`hasFrame`). */
export type PlateDetectionMeta = Record<string, unknown>

export type PlateDetection = {
  id: string
  cameraId: string
  /** Nombre de la cámara que resuelve el servidor; `null` si ya no existe. */
  cameraName?: string | null
  plate: string
  plate_raw?: string | null
  det_confidence?: number | null
  ocr_confidence?: number | null
  /** Existe `GET /detections/plates/:id/crop` (recorte de la patente). */
  hasCrop?: boolean
  /** Existe `GET /detections/plates/:id/frame` (cuadro completo anotado). */
  hasFrame?: boolean
  meta?: PlateDetectionMeta | null
  createdAt: string
}

/**
 * Residente asociado a una detección. Sin `users.update` llega como
 * `{ id, name }` (P5): email y familia son opcionales.
 */
export type User = {
  id: string
  name: string
  email?: string | null
  family?: Family | null
}

export type Family = {
  id: string
  name: string
  address?: string | null
}

export type AccessAttempt = {
  id: string
  method?: string | null
  decision: string
  reason?: string | null
  createdAt: string
  /** Límite para responder un intento `Pendiente`; `null` en los demás. */
  expiresAt?: string | null
  residente?: User | null
  detection: PlateDetection
  /** Pasada a la que pertenece el intento; `null` o ausente en datos antiguos. */
  passage?: AttemptPassage | null
  /** Cámara que pidió la aprobación (puede ser otra que la de `detection`); ausente en datos antiguos. */
  requestedByCamera?: { id: string; name: string | null } | null
}

export async function listPlateDetections(): Promise<PlateDetection[]> {
  try {
    const { data } = await api.get<PlateDetection[]>('/detections/plates')
    return data || []
  } catch (error) {
    if (isAxiosError(error) && error.response) {
      throw new Error(error.response.data.message)
    }
    throw error
  }
}

/** Filtros de `GET /detections/plates/attempts`: se aplican en el servidor. */
export interface AttemptListFilters {
  decision?: string
  cameraId?: string
  /** ISO 8601, inicio del rango (inclusive). */
  from?: string
  /** ISO 8601, fin del rango. */
  to?: string
  /** Patente o parte de ella. */
  search?: string
  /** Por defecto 50 y máximo 100 en el backend. */
  limit?: number
  offset?: number
}

export interface AccessAttemptPage {
  items: AccessAttempt[]
  total: number
}

/** Totales del rango (`GET /detections/plates/attempts/stats`). */
export interface AttemptStats {
  total: number
  denied: number
  pending: number
}

function withParsedPassage(attempt: AccessAttempt): AccessAttempt {
  return { ...attempt, passage: parseAttemptPassage(attempt.passage) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

/**
 * Intentos de acceso del condominio, del más nuevo al más antiguo: `{ items, total }`.
 * Los filtros vacíos no se envían. Un arreglo suelto (forma anterior del
 * endpoint) se acepta como una sola página.
 */
export async function listAccessAttempts(filters: AttemptListFilters = {}): Promise<AccessAttemptPage> {
  const params: Record<string, string | number> = {}
  if (filters.decision) params.decision = filters.decision
  if (filters.cameraId) params.cameraId = filters.cameraId
  if (filters.from) params.from = filters.from
  if (filters.to) params.to = filters.to
  if (filters.search) params.search = filters.search
  if (filters.limit !== undefined) params.limit = filters.limit
  if (filters.offset !== undefined) params.offset = filters.offset
  try {
    const { data } = await api.get<unknown>('/detections/plates/attempts', { params })
    const rawItems: AccessAttempt[] = Array.isArray(data)
      ? data
      : isRecord(data) && Array.isArray(data.items)
        ? (data.items as AccessAttempt[])
        : []
    const items = rawItems.map(withParsedPassage)
    const rawTotal = isRecord(data) && !Array.isArray(data) ? data.total : undefined
    const total = typeof rawTotal === 'number' && rawTotal >= items.length ? Math.floor(rawTotal) : items.length
    return { items, total }
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar los registros de vehículos', {
      401: 'Tu sesión no permite ver los registros de vehículos',
      403: 'No tienes permiso para ver los registros de vehículos',
    })
  }
}

/** Un intento por id (404 si no existe o está fuera de tu alcance). */
export async function getAccessAttempt(id: string): Promise<AccessAttempt> {
  try {
    const { data } = await api.get<AccessAttempt>(`/detections/plates/attempts/${encodeURIComponent(id)}`)
    return withParsedPassage(data)
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el registro', {
      401: 'Tu sesión no permite ver el registro',
      403: 'No tienes permiso para ver el registro',
      404: 'El registro no existe o no pertenece a tu condominio',
    })
  }
}

/** Total, denegados y por aprobar de un rango (sin rango, todo lo visible). */
export async function getAttemptStats(range: { from?: string; to?: string } = {}): Promise<AttemptStats> {
  const params: Record<string, string> = {}
  if (range.from) params.from = range.from
  if (range.to) params.to = range.to
  try {
    const { data } = await api.get<unknown>('/detections/plates/attempts/stats', { params })
    const raw = isRecord(data) ? data : {}
    return { total: toCount(raw.total), denied: toCount(raw.denied), pending: toCount(raw.pending) }
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar los totales', {
      403: 'No tienes permiso para ver los totales',
    })
  }
}

/** Tope de registros que baja una exportación: más allá, conviene acotar el rango. */
export const EXPORT_ATTEMPTS_CAP = 5000

/**
 * Todos los intentos que coinciden con los filtros (de 100 en 100, hasta
 * `EXPORT_ATTEMPTS_CAP`), para exportarlos. `truncated` avisa si hubo más.
 */
export async function listAllAttempts(
  filters: Omit<AttemptListFilters, 'limit' | 'offset'>,
): Promise<{ items: AccessAttempt[]; total: number; truncated: boolean }> {
  const items: AccessAttempt[] = []
  let total = 0
  while (items.length < EXPORT_ATTEMPTS_CAP) {
    const page = await listAccessAttempts({ ...filters, limit: 100, offset: items.length })
    items.push(...page.items)
    total = page.total
    if (page.items.length === 0 || items.length >= page.total) break
  }
  return { items, total, truncated: items.length < total }
}

/** Filtros de `GET /anomalies`: se aplican en el servidor (el listado va paginado y sin foto). */
export interface AnomalyListFilters {
  status?: AnomalyStatus
  type?: string
  cameraId?: string
  /** ISO 8601, inicio del rango (inclusive). */
  from?: string
  /** ISO 8601, fin del rango. */
  to?: string
  /** Texto buscado en el razonamiento de la IA. */
  search?: string
  /** Por defecto 50 y máximo 100 en el backend. */
  limit?: number
  offset?: number
}

/**
 * Anomalías del condominio de la sesión: `GET /anomalies` devuelve
 * `{ items, total }` sin foto (la foto va solo en `GET /anomalies/:id`).
 * Los filtros vacíos no se envían.
 */
export async function listAnomalies(filters: AnomalyListFilters = {}): Promise<AnomalyListPage> {
  const params: Record<string, string | number> = {}
  if (filters.status) params.status = filters.status
  if (filters.type) params.type = filters.type
  if (filters.cameraId) params.cameraId = filters.cameraId
  if (filters.from) params.from = filters.from
  if (filters.to) params.to = filters.to
  if (filters.search) params.search = filters.search
  if (filters.limit !== undefined) params.limit = filters.limit
  if (filters.offset !== undefined) params.offset = filters.offset
  try {
    const { data } = await api.get<unknown>('/anomalies', { params })
    return parseAnomalyListPage(data)
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar las anomalías', {
      401: 'Tu sesión no permite ver las anomalías',
      403: 'No tienes permiso para ver las anomalías',
    })
  }
}

/**
 * Una anomalía con el flag `hasSnapshot`, acotada al condominio de la sesión y
 * con `detections.read` (P6). El aviso por WebSocket no trae el flag: se pide
 * aquí por id (la foto va aparte, `GET /anomalies/:id/snapshot`). También
 * alimenta la vista de detalle.
 */
export async function getAnomaly(id: string): Promise<AnomalyEvent> {
  try {
    const { data } = await api.get<unknown>(`/anomalies/${encodeURIComponent(id)}`)
    const anomaly = parseAnomalyEvent(data)
    if (!anomaly) {
      throw new ApiError('La anomalía llegó con un formato inesperado', null)
    }
    return anomaly
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar la anomalía', {
      401: 'Tu sesión no permite ver la anomalía',
      403: 'No tienes permiso para ver la anomalía',
      404: 'La anomalía no existe o no pertenece a tu condominio',
    })
  }
}

/**
 * Revisa, descarta, marca como falsa alarma o reabre una anomalía
 * (`PATCH /anomalies/:id/status`, permiso `anomalies.resolve`). La respuesta
 * es la anomalía actualizada, sin foto.
 */
export async function updateAnomalyStatus(id: string, status: AnomalyStatus, note?: string): Promise<AnomalyEvent> {
  const trimmed = note?.trim()
  try {
    const { data } = await api.patch<unknown>(`/anomalies/${encodeURIComponent(id)}/status`, {
      status,
      ...(trimmed ? { note: trimmed } : {}),
    })
    const anomaly = parseAnomalyEvent(data)
    if (!anomaly) {
      throw new ApiError('La respuesta del servidor llegó con un formato inesperado', null)
    }
    return anomaly
  } catch (error) {
    throw toApiError(error, 'No se pudo actualizar el estado de la anomalía', {
      401: 'Tu sesión no permite resolver anomalías',
      403: 'No tienes permiso para resolver anomalías',
      404: 'La anomalía no existe o no pertenece a tu condominio',
    })
  }
}
