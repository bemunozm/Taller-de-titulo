/**
 * Clasificación compartida de los errores de `getUserMedia`: la usan `useCameraCapture` (foto de perfil) y
 * `useFaceCaptureSession` (registro del rostro) para no tener dos criterios distintos.
 */

export type CameraFailure = 'denied' | 'unavailable' | 'error'

function errorName(error: unknown): string {
  return error instanceof DOMException || error instanceof Error ? error.name : ''
}

/** Permiso denegado, equipo sin cámara, o la cámara existe pero no arrancó. */
export function classifyCameraFailure(error: unknown): CameraFailure {
  const name = errorName(error)
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'unavailable'
  return 'error'
}

/** La cámara existe pero otra aplicación (u otra pestaña) la tiene tomada. */
export function isCameraBusyError(error: unknown): boolean {
  const name = errorName(error)
  return name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError'
}
