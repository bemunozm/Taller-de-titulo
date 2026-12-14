import type { BiometricState } from '@/types/biometrics'
import { faceEnrollmentStatus, faceProgress } from '@/helpers/biometrics'

/** El estado del registro del rostro con lo que ya está consultado; `null` si no se sabe. */
export function faceRowState(state: BiometricState | undefined): string | null {
  if (!state) return null
  switch (faceEnrollmentStatus(state)) {
    case 'enrolled':
      return `Completo · ${faceProgress(state).done.length} de ${state.poses.length} tomas`
    case 'incomplete':
      return 'Incompleto'
    case 'no_consent':
      return 'Sin configurar'
    case 'consent_outdated':
      return 'Hay que revisarla'
    case 'disabled':
      return 'Función apagada'
    case 'underage':
      return 'No disponible'
  }
}
