import { faceEnrollmentStatus, faceProgress, isFaceInvitationDue } from '@/helpers/biometrics'
import { FACE_PROFILE_ROUTE, PROFILE_FACE_HASH } from '@/helpers/faceProfile'
import { ADMIN_DASHBOARD_PATH, POLICY_UPDATE_PATH, PROFILE_PATH, RESIDENT_DASHBOARD_PATH, policyAcceptanceMode } from '@/helpers/homePath'
import { hasAcceptedCurrentPrivacy } from '@/helpers/onboarding'
import type { BiometricState } from '@/types/biometrics'

/**
 * Lógica pura del banner de pendientes (sin red ni React): qué cosas debe resolver esta persona y en qué orden.
 * Cubre la política del personal (al residente lo bloquea su pantalla) y el registro del rostro.
 */

export type PendingActionId = 'policy' | 'face-review' | 'face-finish' | 'face-invite'

export interface PendingAction {
  id: PendingActionId
  message: string
  actionLabel: string
  to: string
  /** Estado de navegación para volver a donde estaba (solo la política). */
  from?: string
  /** Solo la invitación a registrar el rostro se puede descartar: el consentimiento biométrico debe ser libre (Ley 21.719). */
  dismissible: boolean
  /** `warning`: algo que hay que resolver; `info`: una invitación opcional. */
  tone: 'warning' | 'info'
}

type PolicyUser = Parameters<typeof policyAcceptanceMode>[0] & Parameters<typeof hasAcceptedCurrentPrivacy>[0]

export interface PendingLocation {
  pathname: string
  search: string
  hash: string
}

export interface PendingActionsInput {
  user: PolicyUser
  /** `undefined` mientras carga, si falló o si la cuenta no puede registrar su rostro: sin dato no se afirma nada. */
  biometrics: BiometricState | null | undefined
  /** La cuenta pertenece a una familia (misma regla que el recordatorio de Inicio). */
  invite: boolean
  /** Ya dijo "Ahora no" hace poco, o descartó la tarjeta de Inicio. */
  inviteSnoozed: boolean
  location: PendingLocation
}

/** Pantallas de Inicio: ahí la tarjeta "Reconocimiento en el acceso" ya invita, el banner no la repite. */
const HOME_PATHS: ReadonlyArray<string> = [RESIDENT_DASHBOARD_PATH, ADMIN_DASHBOARD_PATH]

function policyAction(user: PolicyUser, from: string): PendingAction | null {
  if (policyAcceptanceMode(user) !== 'notice') return null
  const firstTime = user?.privacyPolicyAcceptedVersion == null
  // La política está al día: lo pendiente son las condiciones de uso.
  const onlyTerms = hasAcceptedCurrentPrivacy(user)
  return {
    id: 'policy',
    message: firstTime ? 'Revisa la política de privacidad.' : onlyTerms ? 'Actualizamos las condiciones de uso.' : 'Actualizamos la política de privacidad.',
    actionLabel: 'Revisar',
    to: POLICY_UPDATE_PATH,
    from,
    dismissible: false,
    tone: 'warning',
  }
}

function faceAction(state: BiometricState, invite: boolean, inviteSnoozed: boolean, onHome: boolean): PendingAction | null {
  if (!isFaceInvitationDue(state, invite)) return null
  switch (faceEnrollmentStatus(state)) {
    case 'consent_outdated':
      return {
        id: 'face-review',
        message: 'Tu autorización del reconocimiento en el acceso cambió. Revísala para que la puerta te reconozca.',
        actionLabel: 'Revisar',
        to: FACE_PROFILE_ROUTE,
        dismissible: false,
        tone: 'warning',
      }
    case 'incomplete': {
      const remaining = faceProgress(state).remaining
      const missing = remaining === 1 ? 'Te falta 1 foto de tu rostro' : remaining > 1 ? `Te faltan ${remaining} fotos de tu rostro` : 'Te faltan fotos de tu rostro'
      return {
        id: 'face-finish',
        message: `${missing} para que la puerta te reconozca.`,
        actionLabel: 'Completar',
        to: FACE_PROFILE_ROUTE,
        dismissible: false,
        tone: 'warning',
      }
    }
    case 'no_consent':
      if (inviteSnoozed || onHome) return null
      return {
        id: 'face-invite',
        message: 'Si quieres, la puerta peatonal puede reconocerte por tu rostro. Es opcional.',
        actionLabel: 'Conocer',
        to: FACE_PROFILE_ROUTE,
        dismissible: true,
        tone: 'info',
      }
    default:
      return null
  }
}

/** Los pendientes de esta persona, del más al menos prioritario: política, autorización, fotos e invitación. */
export function computePendingActions({ user, biometrics, invite, inviteSnoozed, location }: PendingActionsInput): PendingAction[] {
  if (location.pathname === POLICY_UPDATE_PATH) return []
  const actions: PendingAction[] = []

  const policy = policyAction(user, `${location.pathname}${location.search}${location.hash}`)
  if (policy) actions.push(policy)

  // Dentro de la propia sección del rostro ya está a la vista lo que hay que resolver.
  const onFaceSection = location.pathname === PROFILE_PATH && location.hash === PROFILE_FACE_HASH
  if (biometrics && !onFaceSection) {
    const face = faceAction(biometrics, invite, inviteSnoozed, HOME_PATHS.includes(location.pathname))
    if (face) actions.push(face)
  }
  return actions
}

// ---------------------------------------------------------------------------------------------
// "Ahora no" de la invitación: se recuerda ~30 días en este navegador, por persona
// ---------------------------------------------------------------------------------------------

export const INVITE_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000

export function inviteSnoozeKey(userId: string): string {
  return `vigilia:pending-banner-snoozed:v1:${userId}:face-invite`
}

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** ¿Dijo "Ahora no" hace menos de 30 días? Un valor ilegible o sin almacenamiento cuenta como "no". */
export function isInviteSnoozed(userId: string, now: number = Date.now(), storage: Storage | null = getStorage()): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(inviteSnoozeKey(userId))
    if (raw === null) return false
    const since = Number(raw)
    return Number.isFinite(since) && now - since >= 0 && now - since < INVITE_SNOOZE_MS
  } catch {
    return false
  }
}

export function snoozeInvite(userId: string, now: number = Date.now(), storage: Storage | null = getStorage()): void {
  if (!storage) return
  try {
    storage.setItem(inviteSnoozeKey(userId), String(now))
  } catch {
    // Sin almacenamiento: la invitación vuelve en la próxima visita, no pasa nada más.
  }
}
