import type { Camera } from '@/types/index'

/** Por qué una cámara no se puede reproducir (el visor ni siquiera intenta conectarse). */
export type CameraUnavailableReason = 'inactive' | 'unregistered'

/** Identificador que entiende el endpoint WHEP: el `mountPath` o, en su defecto, el id. */
export function getCameraMount(camera: Camera): string {
  return camera.mountPath ?? camera.id
}

export function getCameraName(camera: Camera): string {
  return camera.name || camera.mountPath || camera.id
}

/**
 * `null` si la cámara está activa y registrada en el servidor de medios. Una
 * cámara sin el campo `active` se considera activa (como hasta ahora).
 */
export function getUnavailableReason(camera: Camera): CameraUnavailableReason | null {
  if (camera.active === false) return 'inactive'
  if (!camera.registeredInMediamtx) return 'unregistered'
  return null
}

/** En línea = activa y registrada. */
export function isCameraOnline(camera: Camera): boolean {
  return getUnavailableReason(camera) === null
}

export function countOnlineCameras(cameras: ReadonlyArray<Camera>): number {
  return cameras.filter(isCameraOnline).length
}

/** Minúsculas y sin tildes: "camara" encuentra "Cámara". */
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

/** Filtra por nombre o ubicación. Una búsqueda vacía devuelve todas, en el mismo orden. */
export function filterCameras(cameras: ReadonlyArray<Camera>, query: string): Camera[] {
  const needle = normalizeForSearch(query)
  if (needle === '') return [...cameras]

  return cameras.filter((camera) => normalizeForSearch(`${camera.name ?? ''} ${camera.location ?? ''}`).includes(needle))
}
