import type { OnboardingReminder, OnboardingStepDefinition } from '@/helpers/onboarding'
import type { OnboardingSummaryRow } from '@/helpers/onboardingSummary'
import { BIOMETRIC_POSES } from '@/types/biometrics'
import type { BiometricPose, BiometricState, GrantConsentPayload } from '@/types/biometrics'

/**
 * Lógica pura del registro del rostro: sin red y sin React. La consumen el paso del asistente, Mi perfil, Inicio
 * y la lista de administración de Usuarios.
 */

// ---------------------------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------------------------

export type FaceEnrollmentStatus = 'disabled' | 'underage' | 'no_consent' | 'consent_outdated' | 'incomplete' | 'enrolled'

/**
 * - `disabled`: el servidor lo tiene apagado, o la cuenta no puede usarlo por un motivo que no se conoce.
 * - `underage`: la cuenta declara ser menor de 18 años.
 * - `no_consent`: sin autorización vigente.
 * - `consent_outdated`: autorizó una versión anterior del texto; debe aceptar de nuevo para seguir.
 * - `incomplete`: autorizó, pero aún no cumple las tomas requeridas.
 * - `enrolled`: autorización vigente y tomas completas.
 *
 * Con `disabled` quien ya autorizó antes igual puede revocar (el servidor lo permite): `state.consent` lo dice.
 */
export function faceEnrollmentStatus(state: BiometricState): FaceEnrollmentStatus {
  if (!state.enabled) return 'disabled'
  if (state.ineligibleReason === 'underage') return 'underage'
  if (!state.eligible || state.ineligibleReason !== null) return 'disabled'
  if (state.consent === null) return 'no_consent'
  if (!state.consent.current) return 'consent_outdated'
  return state.enrolled ? 'enrolled' : 'incomplete'
}

/** ¿Se muestra el paso? No si el servidor lo apagó o la cuenta no es elegible (un menor tampoco ve la invitación). */
export function isFaceEnrollmentOffered(state: BiometricState | null | undefined): state is BiometricState {
  return state != null && state.enabled && state.eligible && state.ineligibleReason === null
}

/**
 * ¿Se invita activamente a registrar el rostro (paso del asistente, fila del resumen, recordatorio de Inicio)?
 * La función debe ofrecerse y, además, la cuenta tener familia (`invite`); quien ya empezó (autorización vigente
 * o desactualizada, o tomas registradas) sigue viéndolo aunque no tenga familia, para no dejar a nadie a medias.
 * Mi perfil no usa esto: ahí el registro está disponible para cualquier cuenta con el permiso.
 */
export function isFaceInvitationDue(state: BiometricState | null | undefined, invite: boolean): state is BiometricState {
  if (!isFaceEnrollmentOffered(state)) return false
  return invite || faceEnrollmentStatus(state) !== 'no_consent'
}

/**
 * ¿Hay que pedir la declaración de mayoría de edad junto con la autorización? Mientras la persona sea elegible,
 * SIEMPRE: el servidor la exige también si la cuenta registra edad >= 18 (`adultDeclarationRequired`).
 */
export function needsAdultDeclaration(state: BiometricState): boolean {
  return isFaceEnrollmentOffered(state) && state.adultDeclarationRequired
}

/** El texto exacto que la persona acepta, o `null` si el servidor no lo entregó. */
export function consentTextOf(state: BiometricState): string | null {
  return state.consentText !== null && state.consentText.trim() !== '' ? state.consentText : null
}

/**
 * ¿Se puede pedir el consentimiento? No sin el texto vigente: nadie acepta lo que no pudo leer. Exige además
 * que el paso se ofrezca y que el servidor informe la versión del texto.
 */
export function canRequestConsent(state: BiometricState | null | undefined): state is BiometricState {
  return isFaceEnrollmentOffered(state) && state.consentTextVersion !== '' && consentTextOf(state) !== null
}

/**
 * Cuerpo de `POST /biometrics/me/consent` con la versión vigente del texto. `null` si no se puede pedir el
 * consentimiento (sin texto) o falta la declaración de mayoría de edad, que el servidor exige SIEMPRE: no se debe enviar.
 */
export function buildConsentPayload(state: BiometricState, options: { adultDeclared?: boolean } = {}): GrantConsentPayload | null {
  if (!canRequestConsent(state)) return null
  if (options.adultDeclared !== true) return null
  return { textVersion: state.consentTextVersion, adultDeclared: true }
}

// ---------------------------------------------------------------------------------------------
// Progreso
// ---------------------------------------------------------------------------------------------

/** Orden en que se sugieren las tomas. */
export const FACE_POSE_ORDER: readonly BiometricPose[] = BIOMETRIC_POSES

export interface FaceProgress {
  /** Poses ya registradas, en el orden sugerido. */
  done: BiometricPose[]
  /** Poses que aún no se registran (las que el servidor ofrece), en el orden sugerido. */
  pending: BiometricPose[]
  /** Las requeridas que faltan (hoy, el frente). */
  missingRequired: BiometricPose[]
  /** Cuántas tomas más hacen falta para cumplir lo requerido y el mínimo. 0 si ya se cumple. */
  remaining: number
  /** Cuántas tomas se piden en total como mínimo. */
  minPoses: number
  /** Cumple las requeridas y el mínimo (no mira el consentimiento: eso es `faceEnrollmentStatus`). */
  complete: boolean
  /** La siguiente toma sugerida: el frente primero (hasta que exista), después las requeridas y el orden de siempre. `null` si no queda ninguna. */
  next: BiometricPose | null
  /** Ya hay tantas tomas como el tope: solo se puede repetir una existente o borrar. */
  atLimit: boolean
}

export function faceProgress(state: BiometricState): FaceProgress {
  const offered = FACE_POSE_ORDER.filter((pose) => state.poses.includes(pose))
  const doneSet = new Set(state.enrollments.map((entry) => entry.pose))
  const done = offered.filter((pose) => doneSet.has(pose))
  const pending = offered.filter((pose) => !doneSet.has(pose))
  const missingRequired = FACE_POSE_ORDER.filter((pose) => state.requiredPoses.includes(pose) && !doneSet.has(pose))
  const remaining = Math.max(state.minPoses - done.length, missingRequired.length)
  // La toma de frente va primero: las demás se comparan con ella y el servidor no las acepta sin ella.
  const frontPending = state.poses.includes('front') && !doneSet.has('front')
  return {
    done,
    pending,
    missingRequired,
    remaining,
    minPoses: state.minPoses,
    complete: remaining === 0,
    next: frontPending ? 'front' : (missingRequired[0] ?? pending[0] ?? null),
    atLimit: state.enrollments.length >= state.maxEnrollments,
  }
}

/**
 * ¿Se puede subir esta pose? La de frente va primero: ninguna otra mientras no esté registrada (el servidor
 * responde 409 `FRONT_REQUIRED`). Repetir una ya registrada la reemplaza (no cuenta contra el tope); una nueva sí.
 */
export function canCapturePose(state: BiometricState, pose: BiometricPose): boolean {
  if (!state.poses.includes(pose)) return false
  if (pose !== 'front' && !state.enrollments.some((entry) => entry.pose === 'front')) return false
  return state.enrollments.some((entry) => entry.pose === pose) || state.enrollments.length < state.maxEnrollments
}

/** La toma de esa pose, si ya está registrada. */
export function enrollmentForPose(state: BiometricState, pose: BiometricPose) {
  return state.enrollments.find((entry) => entry.pose === pose) ?? null
}

// ---------------------------------------------------------------------------------------------
// Paso del asistente, fila del resumen y recordatorio de Inicio
// ---------------------------------------------------------------------------------------------

/**
 * Descriptor del paso. Está en `ONBOARDING_STEP_IDS` y `buildOnboardingSteps` (`helpers/onboarding.ts`), justo
 * después de "Instalar y avisos", y solo se cuenta cuando la función se ofrece (`isFaceEnrollmentOffered`).
 */
export const FACE_ONBOARDING_STEP = { id: 'face', title: 'Reconocimiento en el acceso', optional: true } as const satisfies Pick<OnboardingStepDefinition, 'title' | 'optional'> & { id: string }
export type FaceOnboardingStepId = typeof FACE_ONBOARDING_STEP.id

/** Misma forma que `OnboardingSummaryRow`, con el id y el paso propios del rostro. */
export type FaceSummaryRow = Omit<OnboardingSummaryRow, 'id' | 'fixStep'> & { id: FaceOnboardingStepId; fixStep: FaceOnboardingStepId | null }

function pluralTakes(count: number): string {
  return count === 1 ? '1 toma' : `${count} tomas`
}

/**
 * Fila del resumen final para este paso, con la forma de `buildOnboardingSummary`. `null` si no corresponde
 * mostrarla: el estado aún no llega (o falló) o la persona no puede usarlo. Sin dato no se afirma nada.
 */
export function buildFaceSummaryRow(state: BiometricState | null | undefined, invite = true): FaceSummaryRow | null {
  if (!isFaceInvitationDue(state, invite)) return null
  const label = FACE_ONBOARDING_STEP.title
  const status = faceEnrollmentStatus(state)
  const progress = faceProgress(state)
  switch (status) {
    case 'enrolled':
      return { id: 'face', label, done: true, detail: state.enrollments.length === 1 ? 'Listo: 1 toma registrada.' : `Listo: ${state.enrollments.length} tomas registradas.`, fixStep: null }
    case 'incomplete':
      return { id: 'face', label, done: false, detail: `Faltan ${pluralTakes(progress.remaining)} para terminar.`, fixStep: 'face' }
    case 'consent_outdated':
      return { id: 'face', label, done: false, detail: 'Falta aceptar de nuevo la autorización actualizada.', fixStep: 'face' }
    default:
      return { id: 'face', label, done: false, detail: 'Aún no lo configuras.', fixStep: 'face' }
  }
}

/**
 * Solo la invitación (`face`) se puede descartar para siempre: el consentimiento debe ser libre (Ley 21.719). Las
 * renovaciones (`face-review`, `face-finish`) son pendientes de quien ya empezó: no se descartan, y un descarte
 * guardado antes de esta regla no las oculta.
 */
export type FaceReminderId = Extract<OnboardingReminder['id'], 'face' | 'face-finish' | 'face-review'>
export type FaceReminder = Omit<OnboardingReminder, 'id'> & { id: FaceReminderId }

/** Los tres avisos posibles, para pedir el descarte de cada uno. */
export const FACE_REMINDER_IDS: readonly FaceReminderId[] = ['face', 'face-finish', 'face-review']

interface FaceReminderInput {
  /** `undefined` mientras carga o si falló: sin dato no se recuerda nada. */
  state: BiometricState | null | undefined
  /** Los avisos que la persona ya descartó (queda guardado por persona, como los demás). */
  dismissed?: ReadonlyArray<FaceReminderId>
  /** Destino de la acción; `null` si abre una hoja en el mismo panel. */
  to?: string | null
  /** La cuenta pertenece a una familia: sin ella solo se recuerda a quien ya empezó. Por defecto, sí. */
  invite?: boolean
}

/**
 * Recordatorio de Inicio para este paso, con la forma de `computeOnboardingReminders` (que no lo incluye aún).
 * Aparece mientras falta algo: sin autorización, con una versión vieja del texto, o con tomas incompletas.
 */
export function computeFaceReminder({ state, dismissed = [], to = null, invite = true }: FaceReminderInput): FaceReminder | null {
  if (!isFaceInvitationDue(state, invite)) return null
  const status = faceEnrollmentStatus(state)
  if (status === 'enrolled') return null
  const action = { to } as const
  let reminder: FaceReminder
  if (status === 'consent_outdated') {
    reminder = { ...action, id: 'face-review', title: 'Revisa tu autorización', detail: 'La autorización cambió y hay que aceptarla de nuevo para seguir con tu registro.', actionLabel: 'Revisar', dismissible: false }
  } else if (status === 'incomplete') {
    reminder = { ...action, id: 'face-finish', title: 'Termina tu registro', detail: `Faltan ${pluralTakes(faceProgress(state).remaining)} para completarlo.`, actionLabel: 'Continuar', dismissible: false }
  } else {
    reminder = { ...action, id: 'face', title: 'Reconocimiento en el acceso', detail: 'Puedes configurarlo cuando quieras, con unas tomas desde la cámara de tu equipo.', actionLabel: 'Configurar', dismissible: true }
  }
  return reminder.id === 'face' && dismissed.includes('face') ? null : reminder
}
