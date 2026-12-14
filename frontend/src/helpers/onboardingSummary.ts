import { hasAcceptedCurrentLegal, type DeviceSignals, type OnboardingStepId } from '@/helpers/onboarding'
import { buildFaceSummaryRow } from '@/helpers/biometrics'
import type { BiometricState } from '@/types/biometrics'
import type { Household } from '@/types/household'

export interface OnboardingSummaryRow {
  id: 'privacy' | 'profile' | 'device' | 'face' | 'vehicles' | 'household' | 'visits'
  label: string
  done: boolean
  /** No depende de la persona: este equipo no puede (p. ej. no admite avisos). Cuenta como "no pendiente". */
  unavailable?: boolean
  detail: string
  /** Paso al que volver para completarlo; `null` si no depende de la persona. */
  fixStep: OnboardingStepId | null
}

interface SummaryInput {
  user: {
    phone?: string | null
    hasProfilePicture?: boolean | null
    isHouseholdHead?: boolean
    privacyPolicyAcceptedVersion?: string | null
    currentPrivacyPolicyVersion?: string | null
    termsAcceptedVersion?: string | null
    currentTermsVersion?: string | null
  }
  /** `undefined` mientras carga o si falló: la fila se cuenta como pendiente sin afirmar nada falso. */
  vehicleCount: number | undefined
  visitCount: number | undefined
  /** `null`: la persona no tiene hogar. `undefined`: carga o error. */
  household: Household | null | undefined
  /** Lo que el navegador dice de este equipo, en vivo. Sin él no se agrega la fila. */
  device?: DeviceSignals
  /** Estado del registro del rostro; sin él (carga, error o no se ofrece) no se agrega la fila. */
  face?: BiometricState | null
  /** La cuenta pertenece a una familia: sin ella la fila del rostro solo sale si ya empezó. Por defecto, sí. */
  inviteFace?: boolean
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`
}

function householdRow(household: Household | null | undefined, isHead: boolean): OnboardingSummaryRow {
  const label = 'Tu hogar'
  if (household === undefined) return { id: 'household', label, done: false, detail: 'No pudimos revisarlo ahora.', fixStep: 'household' }
  if (household === null) return { id: 'household', label, done: false, detail: 'La administración todavía no te asigna a un hogar.', fixStep: null }
  if (!isHead) {
    return { id: 'household', label, done: true, detail: household.name ? `Eres parte de ${household.name}.` : 'Ya eres parte de un hogar.', fixStep: null }
  }
  // "Otras personas": las vigentes (no deshabilitadas) además del titular, sin contar por cuenta propia el tope.
  const others = household.members.filter((member) => member.status !== 'disabled' && member.id !== household.headUserId).length
  const pending = household.pendingInvitations
  if (others === 0 && pending === 0) return { id: 'household', label, done: false, detail: 'Aún no invitas a nadie.', fixStep: 'household' }
  const parts = [
    ...(others > 0 ? [`${plural(others, 'persona más', 'personas más')} en tu hogar`] : []),
    ...(pending > 0 ? [`${plural(pending, 'solicitud', 'solicitudes')} esperando aprobación`] : []),
  ]
  const sentence = parts.join(' y ')
  return { id: 'household', label, done: true, detail: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`, fixStep: null }
}

function deviceRow(device: DeviceSignals): OnboardingSummaryRow {
  const label = 'Instalación y avisos'
  if (device.notifications === 'unavailable') {
    return { id: 'device', label, done: true, unavailable: true, detail: 'Los avisos no están disponibles en este equipo.', fixStep: null }
  }
  if (device.notifications === 'active') {
    return {
      id: 'device',
      label,
      done: true,
      detail: device.installed ? 'Vigilia está instalada y los avisos están activos.' : 'Los avisos están activos en este equipo.',
      fixStep: null,
    }
  }
  return {
    id: 'device',
    label,
    done: false,
    detail: device.installed ? 'Vigilia está instalada, falta activar los avisos.' : 'Falta instalar Vigilia y activar los avisos.',
    fixStep: 'device',
  }
}

/** Lo configurado y lo pendiente, para la pantalla final. */
export function buildOnboardingSummary({ user, vehicleCount, visitCount, household, device, face, inviteFace = true }: SummaryInput): OnboardingSummaryRow[] {
  const faceRow = buildFaceSummaryRow(face, inviteFace)
  const hasPhone = typeof user.phone === 'string' && user.phone.trim() !== ''
  const isHead = user.isHouseholdHead === true
  const privacyDone = hasAcceptedCurrentLegal(user)

  return [
    {
      id: 'privacy',
      label: 'Privacidad',
      done: privacyDone,
      detail: privacyDone ? 'Aceptaste la política de privacidad y los términos de uso.' : 'Falta aceptar la política de privacidad y los términos de uso.',
      fixStep: 'privacy',
    },
    {
      id: 'profile',
      label: 'Tus datos',
      done: hasPhone,
      detail: hasPhone ? (user.hasProfilePicture === true ? 'Teléfono y foto de perfil listos.' : 'Teléfono listo, sin foto de perfil.') : 'Falta tu teléfono.',
      fixStep: 'profile',
    },
    ...(device ? [deviceRow(device)] : []),
    ...(faceRow ? [faceRow] : []),
    {
      id: 'vehicles',
      label: 'Tus vehículos',
      done: (vehicleCount ?? 0) > 0,
      detail:
        vehicleCount === undefined
          ? 'No pudimos revisarlos ahora.'
          : vehicleCount === 0
            ? 'Aún no registras ninguno.'
            : vehicleCount === 1
              ? '1 vehículo registrado.'
              : `${vehicleCount} vehículos registrados.`,
      fixStep: 'vehicles',
    },
    householdRow(household, isHead),
    {
      id: 'visits',
      label: 'Visitas',
      done: (visitCount ?? 0) > 0,
      detail:
        visitCount === undefined
          ? 'No pudimos revisarlas ahora.'
          : visitCount === 0
            ? 'Aún no creas ninguna.'
            : visitCount === 1
              ? '1 visita creada.'
              : `${visitCount} visitas creadas.`,
      fixStep: 'visits',
    },
  ]
}
