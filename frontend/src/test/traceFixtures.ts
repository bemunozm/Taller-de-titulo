import { AxiosError, type AxiosResponse } from 'axios'
import type { AccessAttempt, AnomalyEvent, AnomalyListItem } from '@/api/DetectionsAPI'
import type { PedestrianPassage } from '@/types/pedestrianPassage'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'
import { imageBlob } from './imageBlob'

/** Error como el que lanza axios para un estado HTTP (lo que `toApiError` espera). */
export function axiosError(status: number, message: string): AxiosError {
  const response = { status, data: { message }, statusText: '', headers: {}, config: {} } as unknown as AxiosResponse
  return new AxiosError(message, 'ERR_BAD_REQUEST', undefined, undefined, response)
}

interface RequestConfig {
  params?: Record<string, unknown>
}

/** Respuesta de una ruta: datos, un Blob (imagen) o un error que se lanza. */
type Handler = (config: RequestConfig | undefined, url: string) => unknown

export type Route = readonly [match: string | RegExp, handler: Handler]

/**
 * `api.get` que responde según la URL. Cada ruta devuelve los datos, o un `Error`
 * para que la llamada falle. Una URL sin ruta falla con 404 (así un test se entera
 * de lo que no previó).
 */
export function routeGet(routes: ReadonlyArray<Route>) {
  return async (url: string, config?: RequestConfig): Promise<{ data: unknown }> => {
    for (const [match, handler] of routes) {
      const hit = typeof match === 'string' ? url === match : match.test(url)
      if (!hit) continue
      const data = handler(config, url)
      if (data instanceof Error) throw data
      return { data }
    }
    throw axiosError(404, `Sin ruta de prueba para ${url}`)
  }
}

/** Ruta que sirve una imagen cualquiera para las fotos de evidencia. */
export const IMAGE_ROUTE: Route = [/\/(frame|crop|snapshot|face)$/, () => imageBlob()]

export const CAMERAS_ROUTE: Route = [
  '/cameras',
  () => [
    { id: 'cam-1', name: 'Portón principal' },
    { id: 'cam-2', name: 'Cerco norte' },
  ],
]

export function makeAttempt(overrides: Partial<AccessAttempt> = {}): AccessAttempt {
  return {
    id: 'a41f09c2-7be3-4d1a-9a10-000000000001',
    method: 'Patente - Entrada',
    decision: 'Permitido',
    reason: 'Vehículo residente registrado y activo',
    createdAt: new Date(2026, 11, 5, 18, 4, 12).toISOString(),
    expiresAt: null,
    residente: { id: 'u1', name: 'Camila Rojas', family: { id: 'f1', name: 'Rojas Pérez', address: 'Casa 14' } },
    detection: {
      id: 'd1',
      cameraId: 'cam-1',
      cameraName: 'Portón principal',
      plate: 'KJTR42',
      plate_raw: 'KJTR42',
      det_confidence: 0.97,
      ocr_confidence: 0.96,
      hasCrop: true,
      hasFrame: true,
      meta: {
        char_confidences: [0.99, 0.98, 0.97, 0.95, 0.96, 0.98],
        track: { id: 3, reads: 8, votes: 7, winner_share: 0.875, settled: true },
        confirmed_by: 'track-vote',
      },
      createdAt: new Date(2026, 11, 5, 18, 4, 12, 0).toISOString(),
    },
    passage: {
      id: 'p1',
      direction: 'entry',
      directionSource: 'line',
      firstSeenAt: new Date(2026, 11, 5, 18, 4, 5).toISOString(),
      lastSeenAt: new Date(2026, 11, 5, 18, 4, 12).toISOString(),
      sightingCount: 2,
      sightings: [
        { detectionId: 'd0', cameraId: 'cam-9', cameraName: 'Acceso calle', at: new Date(2026, 11, 5, 18, 4, 5).toISOString(), direction: 'entry', directionSource: 'motion', hasCrop: false, hasFrame: true },
        { detectionId: 'd1', cameraId: 'cam-1', cameraName: 'Portón principal', at: new Date(2026, 11, 5, 18, 4, 12).toISOString(), direction: 'entry', directionSource: 'line', hasCrop: true, hasFrame: true },
      ],
    },
    ...overrides,
  }
}

export function makeAnomaly(overrides: Partial<AnomalyEvent> = {}): AnomalyEvent {
  return {
    id: '7c2e51aa-0d94-4b6f-8a10-000000000002',
    cameraId: 'cam-2',
    cameraName: 'Cerco norte',
    anomalyType: 'intrusion',
    confidence: 0.86,
    durationSeconds: 42,
    trackId: 318,
    suspicionLevel: 'HIGH',
    aiReasoning: 'Una persona adulta cruzó el cerco norte y sigue de pie junto al muro.',
    timestamp: new Date(2026, 11, 5, 18, 10, 0).toISOString(),
    status: 'open',
    aiStatus: 'done',
    aiFalsePositive: false,
    hasSnapshot: true,
    ...overrides,
  }
}

export function makeAnomalyItem(overrides: Partial<AnomalyListItem> = {}): AnomalyListItem {
  return makeAnomaly(overrides)
}

export function makePassage(overrides: Partial<PedestrianPassage> = {}): PedestrianPassage {
  return {
    id: '19be7730-55c1-4e02-8a10-000000000003',
    cameraId: 'cam-3',
    cameraName: 'Acceso peatonal',
    direction: 'entry',
    crossedAt: new Date(2026, 11, 5, 18, 6, 31).toISOString(),
    hasSnapshot: true,
    hasFace: false,
    faceQuality: null,
    ...overrides,
  }
}

/** Un vehículo que cruzó sin que se leyera su patente. */
export function makeCrossing(overrides: Partial<VehicleCrossingItem> = {}): VehicleCrossingItem {
  return {
    id: 'c5a1e2d4-0000-4000-8000-000000000001',
    cameraId: 'cam-1',
    cameraName: 'Portón HD',
    direction: 'entry',
    crossedAt: new Date(2026, 11, 5, 18, 10, 30).toISOString(),
    firstSeenAt: new Date(2026, 11, 5, 18, 10, 27).toISOString(),
    wokeAt: null,
    readBy: 'none',
    counted: true,
    passageId: null,
    hasSnapshot: true,
    hasFrame: true,
    ...overrides,
  }
}
