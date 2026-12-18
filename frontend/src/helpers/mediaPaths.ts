// Rutas de las imágenes que sirve el backend (contracts/media-storage.json, sección
// `read`). Módulo puro, sin red: cada función devuelve `null` cuando el flag del
// recurso dice que no hay imagen, para que nadie pida un archivo que no existe.

interface HasSnapshot {
  id: string
  hasSnapshot?: boolean | null
}

/** Lo mínimo de una detección de patente para pedir sus imágenes: el id y los flags. */
export interface DetectionImageSource {
  id: string
  hasCrop?: boolean | null
  hasFrame?: boolean | null
}

interface HasProfilePicture {
  id: string
  hasProfilePicture?: boolean | null
}

function enc(id: string): string {
  return encodeURIComponent(id)
}

/** Raíz común de la caché de imágenes (react-query): `['media', <ruta>]`. */
export const MEDIA_QUERY_KEY = 'media'

export function mediaQueryKey(path: string): readonly [typeof MEDIA_QUERY_KEY, string] {
  return [MEDIA_QUERY_KEY, path]
}

export function anomalySnapshotPath(anomaly: HasSnapshot | null | undefined): string | null {
  return anomaly?.hasSnapshot === true ? `/anomalies/${enc(anomaly.id)}/snapshot` : null
}

export function pedestrianPassageSnapshotPath(passage: HasSnapshot | null | undefined): string | null {
  return passage?.hasSnapshot === true ? `/pedestrian-passages/${enc(passage.id)}/snapshot` : null
}

/** Mejor captura del rostro de un paso peatonal (`null` si el paso no tiene rostro). */
export function pedestrianPassageFacePath(passage: { id: string; hasFace?: boolean } | null | undefined): string | null {
  return passage?.hasFace === true ? `/pedestrian-passages/${enc(passage.id)}/face` : null
}

/** Recorte de la patente. */
export function plateCropPath(detection: DetectionImageSource | null | undefined): string | null {
  return detection?.hasCrop === true ? `/detections/plates/${enc(detection.id)}/crop` : null
}

/** Cuadro completo anotado. */
export function plateFramePath(detection: DetectionImageSource | null | undefined): string | null {
  return detection?.hasFrame === true ? `/detections/plates/${enc(detection.id)}/frame` : null
}

/** Recorte del vehículo de un cruce sin patente leída. */
export function vehicleCrossingSnapshotPath(crossing: HasSnapshot | null | undefined): string | null {
  return crossing?.hasSnapshot === true ? `/detections/vehicle-crossings/${enc(crossing.id)}/snapshot` : null
}

/** Cuadro completo de un cruce (con el vehículo recuadrado). */
export function vehicleCrossingFramePath(crossing: { id: string; hasFrame?: boolean | null } | null | undefined): string | null {
  return crossing?.hasFrame === true ? `/detections/vehicle-crossings/${enc(crossing.id)}/frame` : null
}

export function profilePicturePath(user: HasProfilePicture | null | undefined): string | null {
  return user?.hasProfilePicture === true ? `/users/${enc(user.id)}/profile-picture` : null
}

/** Recorte alineado (112x112) de una pose propia del registro del rostro. */
export function faceEnrollmentImagePath(enrollment: { id: string } | null | undefined): string | null {
  return enrollment ? `/biometrics/me/enrollments/${enc(enrollment.id)}/image` : null
}

/** ¿La detección tiene al menos una imagen (recorte o cuadro completo)? */
export function hasPlateImage(detection: DetectionImageSource | null | undefined): boolean {
  return detection?.hasCrop === true || detection?.hasFrame === true
}
