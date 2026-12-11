import { GUARDIAN_FACE_MODES, parseGuardianFaceMode, type GuardianFaceMode } from '@/types/index'

/**
 * Niveles del rostro por cámara (`contracts/pedestrian-passage.json`, `backend/src/cameras/guardian-face-mode.ts`).
 * Puro y sin red. Un nivel ausente o desconocido cuenta como `off`.
 */

/** De menor a mayor alcance. */
export const FACE_MODE_ORDER: readonly GuardianFaceMode[] = GUARDIAN_FACE_MODES

/** Permiso que se exige ADEMÁS de `cameras.enable-ia` para poner cada nivel. */
const EXTRA_PERMISSION: Partial<Record<GuardianFaceMode, string>> = {
  shadow: 'biometrics.manage',
}

/** Posición del nivel en el orden (0 = `off`). */
export function faceModeRank(mode: unknown): number {
  return FACE_MODE_ORDER.indexOf(parseGuardianFaceMode(mode))
}

/** ¿El nivel guarda el recorte del rostro? (`bestshot` y `shadow`). */
export function faceModeCapturesFace(mode: unknown): boolean {
  const parsed = parseGuardianFaceMode(mode)
  return parsed === 'bestshot' || parsed === 'shadow'
}

/** ¿El nivel compara el rostro con los registrados? Solo `shadow`. */
export function faceModeCompares(mode: unknown): boolean {
  return parseGuardianFaceMode(mode) === 'shadow'
}

/** Permiso adicional que exige poner ese nivel, o `null` si basta `cameras.enable-ia`. */
export function faceModeExtraPermission(mode: unknown): string | null {
  return EXTRA_PERMISSION[parseGuardianFaceMode(mode)] ?? null
}

/** ¿Pasar de `from` a `to` sube el alcance? (bajar de nivel solo exige `cameras.enable-ia`). */
export function faceModeRaises(from: unknown, to: unknown): boolean {
  return faceModeRank(to) > faceModeRank(from)
}

/**
 * Niveles que una persona con esos permisos puede poner. `off` y `bestshot` piden `cameras.enable-ia`;
 * `shadow` pide además `biometrics.manage`. Sin `cameras.enable-ia` no puede poner ninguno.
 */
export function selectableFaceModes(hasPermission: (permission: string) => boolean): GuardianFaceMode[] {
  if (!hasPermission('cameras.enable-ia')) return []
  return FACE_MODE_ORDER.filter((mode) => {
    const extra = faceModeExtraPermission(mode)
    return extra === null || hasPermission(extra)
  })
}
