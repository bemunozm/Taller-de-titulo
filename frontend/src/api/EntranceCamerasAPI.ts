import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import { MAX_ENTRANCE_CAMERAS } from '@/helpers/directCall'

/**
 * Cámaras de la entrada de cada kiosco (`/concierge/entrance-cameras`, docs/modulos/kiosco-voz-gpt-live.md §17).
 * Espejo de `backend/src/digital-concierge/entrance-cameras/entrance-cameras.service.ts`.
 */

export type EntranceKioskType = 'web-kiosk' | 'virtual-kiosk'

export interface EntranceKiosk {
  /** `Hub.id` (uuid). */
  id: string
  type: EntranceKioskType
  location: string
  active: boolean
  /** En el orden en que el residente las verá; la primera se abre sola. */
  cameraIds: string[]
}

export interface EntranceCameraOption {
  id: string
  name: string
}

export interface EntranceCamerasOverview {
  kiosks: EntranceKiosk[]
  /** Cámaras activas del condominio para elegir. */
  cameras: EntranceCameraOption[]
}

export { MAX_ENTRANCE_CAMERAS }

export class UnexpectedEntranceCamerasResponseError extends Error {
  constructor() {
    super('Respuesta inesperada del servidor.')
    this.name = 'UnexpectedEntranceCamerasResponseError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function parseKiosk(value: unknown): EntranceKiosk {
  if (!isRecord(value)) throw new UnexpectedEntranceCamerasResponseError()
  const { id, type, location, active, cameraIds } = value
  if (
    typeof id !== 'string' ||
    (type !== 'web-kiosk' && type !== 'virtual-kiosk') ||
    typeof location !== 'string' ||
    typeof active !== 'boolean' ||
    !isStringArray(cameraIds)
  ) {
    throw new UnexpectedEntranceCamerasResponseError()
  }
  return { id, type, location, active, cameraIds: [...cameraIds] }
}

function parseCamera(value: unknown): EntranceCameraOption {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') {
    throw new UnexpectedEntranceCamerasResponseError()
  }
  return { id: value.id, name: value.name }
}

export function parseEntranceCamerasOverview(data: unknown): EntranceCamerasOverview {
  if (!isRecord(data) || !Array.isArray(data.kiosks) || !Array.isArray(data.cameras)) {
    throw new UnexpectedEntranceCamerasResponseError()
  }
  return { kiosks: data.kiosks.map(parseKiosk), cameras: data.cameras.map(parseCamera) }
}

const FORBIDDEN = 'No tienes permiso para elegir las cámaras de la entrada.'

export async function getEntranceCameras(): Promise<EntranceCamerasOverview> {
  try {
    const { data } = await api.get<unknown>('/concierge/entrance-cameras')
    return parseEntranceCamerasOverview(data)
  } catch (error) {
    if (error instanceof UnexpectedEntranceCamerasResponseError) throw error
    throw toApiError(error, 'No pudimos cargar las cámaras de la entrada.', { 403: FORBIDDEN })
  }
}

/** Reemplaza la lista ordenada de un kiosco. Vacía: sin video en la llamada. */
export async function updateEntranceCameras(kioskId: string, cameraIds: readonly string[]): Promise<EntranceKiosk> {
  try {
    const { data } = await api.put<unknown>(`/concierge/entrance-cameras/${encodeURIComponent(kioskId)}`, { cameraIds: [...cameraIds] })
    return parseKiosk(data)
  } catch (error) {
    if (error instanceof UnexpectedEntranceCamerasResponseError) throw error
    throw toApiError(error, 'No pudimos guardar las cámaras de la entrada.', { 403: FORBIDDEN })
  }
}
