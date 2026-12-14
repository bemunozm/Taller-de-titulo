import { DEVICES_ROUTE } from '@/helpers/notificationSettingsRoutes'
import { FACE_ONBOARDING_STEP, isFaceInvitationDue } from '@/helpers/biometrics'
import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { TERMS_VERSION } from '@/legal/legalVersions'
import type { BiometricState } from '@/types/biometrics'

/**
 * Pasos de la configuración guiada del residente, como lista declarativa. Para sumar un paso se agrega su id
 * aquí (en el orden canónico) y su pantalla en `onboardingSteps.tsx`: el asistente, la barra de progreso y la
 * reanudación no cambian. Los pasos condicionales (como "Reconocimiento en el acceso") no están en
 * `ONBOARDING_STEPS`: `buildOnboardingSteps` los suma según lo que el servidor ofrece.
 *
 * "Instalar y avisos" va justo después de Privacidad a propósito: en iPhone la persona instala Vigilia desde
 * Safari y abre la app instalada, que es otra ventana con almacenamiento propio (el paso guardado en
 * `localStorage` no la sigue). Sin dato guardado la reanudación parte del primer paso posterior a Privacidad,
 * así que al iniciar sesión en la app instalada cae justo aquí. Por eso el paso del rostro va DESPUÉS de
 * "Instalar y avisos" y nunca entre Privacidad y él.
 */
export const ONBOARDING_STEP_IDS = ['welcome', 'profile', 'privacy', 'device', 'face', 'vehicles', 'household', 'visits', 'done'] as const
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number]

export interface OnboardingStepDefinition {
  id: OnboardingStepId
  /** Nombre corto, para el lector de pantalla y el resumen. */
  title: string
  /** Se puede dejar para después ("Ahora no"). */
  optional: boolean
}

export const ONBOARDING_STEPS: readonly OnboardingStepDefinition[] = [
  { id: 'welcome', title: 'Bienvenida', optional: false },
  { id: 'profile', title: 'Tus datos', optional: true },
  { id: 'privacy', title: 'Privacidad', optional: false },
  { id: 'device', title: 'Instalar y avisos', optional: true },
  { id: 'vehicles', title: 'Tus vehículos', optional: true },
  { id: 'household', title: 'Tu hogar', optional: true },
  { id: 'visits', title: 'Visitas', optional: true },
  { id: 'done', title: 'Listo', optional: false },
]

/**
 * Los pasos que de verdad se muestran: los de siempre y, solo si el servidor ofrece el registro del rostro
 * (función encendida y cuenta elegible), "Reconocimiento en el acceso" justo después de "Instalar y avisos".
 * Mientras el estado carga o falla (`undefined`) la lista es la de siempre: el paso no se cuenta.
 * `invite` es que la cuenta pertenece a una familia (`belongsToHousehold`): sin ella el paso solo se suma si la
 * persona ya empezó (autorización vigente o desactualizada, o tomas), para no dejarla a medias. Por defecto, sí.
 */
export function buildOnboardingSteps(biometrics: BiometricState | null | undefined, invite = true): readonly OnboardingStepDefinition[] {
  if (!isFaceInvitationDue(biometrics, invite)) return ONBOARDING_STEPS
  const deviceIndex = ONBOARDING_STEPS.findIndex((step) => step.id === 'device')
  const steps = [...ONBOARDING_STEPS]
  steps.splice(deviceIndex + 1, 0, { ...FACE_ONBOARDING_STEP })
  return steps
}

/**
 * Posición de un paso en la lista. Si el paso ya no se ofrece (p. ej. quedó guardado `face` y la función se
 * apagó) cae en el siguiente paso del orden canónico que sí está; `-1` solo con un id desconocido.
 */
export function indexOfStep(steps: readonly OnboardingStepDefinition[], id: OnboardingStepId): number {
  const exact = steps.findIndex((step) => step.id === id)
  if (exact >= 0) return exact
  const canonical = ONBOARDING_STEP_IDS.indexOf(id)
  if (canonical < 0) return -1
  for (const later of ONBOARDING_STEP_IDS.slice(canonical + 1)) {
    const found = steps.findIndex((step) => step.id === later)
    if (found >= 0) return found
  }
  return -1
}

/** El paso que ningún otro permite saltarse: hasta aceptar la política no se avanza más allá. */
export const PRIVACY_STEP_ID: OnboardingStepId = 'privacy'

interface PrivacyAcceptance {
  privacyPolicyAcceptedVersion?: string | null
  /** La versión que el servidor acepta hoy (`GET /auth/user`). */
  currentPrivacyPolicyVersion?: string | null
}

/**
 * La versión de la política que se acepta en el asistente: la que informa el servidor y, solo si el campo no
 * viene (backend antiguo), la que trae esta aplicación.
 */
export function currentPrivacyVersion(user: Pick<PrivacyAcceptance, 'currentPrivacyPolicyVersion'> | null | undefined): string {
  const fromServer = user?.currentPrivacyPolicyVersion
  return typeof fromServer === 'string' && fromServer !== '' ? fromServer : PRIVACY_POLICY_VERSION
}

/** ¿Aceptó la versión vigente de la política? Una versión anterior pide aceptar de nuevo. */
export function hasAcceptedCurrentPrivacy(user: PrivacyAcceptance | null | undefined): boolean {
  return user != null && user.privacyPolicyAcceptedVersion === currentPrivacyVersion(user)
}

interface TermsAcceptance {
  termsAcceptedVersion?: string | null
  /** La versión de los términos que el servidor acepta hoy (`GET /auth/user`). */
  currentTermsVersion?: string | null
}

/** La versión de los términos de uso que se acepta: la del servidor y, si el campo no viene, la de esta aplicación. */
export function currentTermsVersion(user: Pick<TermsAcceptance, 'currentTermsVersion'> | null | undefined): string {
  const fromServer = user?.currentTermsVersion
  return typeof fromServer === 'string' && fromServer !== '' ? fromServer : TERMS_VERSION
}

/**
 * La versión de los términos que hay que enviar al aceptar: solo si el servidor la informó. Un backend anterior a los
 * términos no la trae, y entonces el cuerpo lleva solo la política (sigue funcionando).
 */
export function termsVersionToAccept(user: Pick<TermsAcceptance, 'currentTermsVersion'> | null | undefined): string | undefined {
  const fromServer = user?.currentTermsVersion
  return typeof fromServer === 'string' && fromServer !== '' ? fromServer : undefined
}

/**
 * ¿Aceptó la versión vigente de los términos de uso? Si el servidor no informa `currentTermsVersion` (backend anterior
 * a los términos) no hay términos que aceptar: cuenta como aceptado, igual que en `needsPolicyAcceptance`.
 */
export function hasAcceptedCurrentTerms(user: TermsAcceptance | null | undefined): boolean {
  if (user == null) return false
  if (termsVersionToAccept(user) === undefined) return true
  return user.termsAcceptedVersion === currentTermsVersion(user)
}

/** Política de privacidad y términos de uso: ambos en su versión vigente (se aceptan juntos). */
export function hasAcceptedCurrentLegal(user: (PrivacyAcceptance & TermsAcceptance) | null | undefined): boolean {
  return hasAcceptedCurrentPrivacy(user) && hasAcceptedCurrentTerms(user)
}

// ---------------------------------------------------------------------------------------------
// Reanudación: el paso se guarda por persona en el navegador y se corrige con los datos reales
// ---------------------------------------------------------------------------------------------

const STORAGE_PREFIX = 'vigilia:onboarding:v1:'

export function onboardingStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`
}

function isStepId(value: unknown): value is OnboardingStepId {
  return typeof value === 'string' && (ONBOARDING_STEP_IDS as readonly string[]).includes(value)
}

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    // Algunos navegadores bloquean el almacenamiento (modo privado, permisos): se sigue sin reanudar.
    return null
  }
}

export function loadOnboardingStep(userId: string, storage: Storage | null = getStorage()): OnboardingStepId | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(onboardingStorageKey(userId))
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    const step = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).step : undefined
    return isStepId(step) ? step : null
  } catch {
    return null
  }
}

export function saveOnboardingStep(userId: string, step: OnboardingStepId, storage: Storage | null = getStorage()): void {
  if (!storage) return
  try {
    storage.setItem(onboardingStorageKey(userId), JSON.stringify({ step }))
  } catch {
    // Sin cupo o sin permiso: no pasa nada, solo no se podrá retomar en el mismo paso.
  }
}

export function clearOnboardingStep(userId: string, storage: Storage | null = getStorage()): void {
  if (!storage) return
  try {
    storage.removeItem(onboardingStorageKey(userId))
  } catch {
    // Igual que al guardar.
  }
}

interface InitialStepInput {
  steps?: readonly OnboardingStepDefinition[]
  /** Lo último que se guardó en este navegador, si hay algo. */
  stored: OnboardingStepId | null
  privacyAccepted: boolean
}

/**
 * Índice del paso en que se retoma. Sin política aceptada nunca pasa del paso de privacidad (aunque el
 * navegador recuerde uno posterior); con ella aceptada y sin nada guardado (otro equipo, datos del
 * navegador borrados) se retoma justo después de la privacidad, que es lo último que el servidor sabe.
 */
export function resolveInitialStepIndex({ steps = ONBOARDING_STEPS, stored, privacyAccepted }: InitialStepInput): number {
  const privacyIndex = steps.findIndex((step) => step.id === PRIVACY_STEP_ID)
  const storedIndex = stored === null ? -1 : indexOfStep(steps, stored)
  const last = steps.length - 1

  if (!privacyAccepted) {
    const wanted = storedIndex < 0 ? 0 : storedIndex
    return privacyIndex < 0 ? Math.min(wanted, last) : Math.min(wanted, privacyIndex)
  }
  if (storedIndex >= 0) return Math.min(storedIndex, last)
  return Math.min(privacyIndex < 0 ? 0 : privacyIndex + 1, last)
}

// ---------------------------------------------------------------------------------------------
// Pendientes que el panel recuerda tras la configuración
// ---------------------------------------------------------------------------------------------

/**
 * `face`, `face-finish` y `face-review` son tres avisos distintos del registro del rostro (configurar, terminar,
 * revisar la autorización): cada uno se descarta por separado, para que descartar uno no oculte para siempre otro.
 */
export type OnboardingReminderId = 'vehicles' | 'household' | 'phone' | 'device' | 'face' | 'face-finish' | 'face-review'

export interface OnboardingReminder {
  id: OnboardingReminderId
  title: string
  detail: string
  /** Destino de la acción; `null` cuando la acción abre una hoja en el mismo panel. */
  to: string | null
  actionLabel: string
  /** Se puede descartar para siempre (queda guardado por persona). */
  dismissible: boolean
}

/**
 * Lo que el navegador dice de este equipo, leído en vivo (nunca guardado):
 * - `installed`: Vigilia corre como app instalada.
 * - `notifications`: `active` ya recibe avisos; `pending` se pueden activar (o falta instalar/desbloquear);
 *   `unavailable` este equipo no puede (no es un pendiente de la persona); `undefined` todavía se averigua.
 */
export interface DeviceSignals {
  installed?: boolean
  notifications?: 'active' | 'pending' | 'unavailable'
}

interface ReminderInput {
  /** `undefined` mientras cargan: sin dato no se recuerda nada (evita parpadeos). */
  vehicleCount: number | undefined
  /** Es el titular del hogar. */
  isHouseholdHead: boolean
  /** Puede invitar (titular con el permiso); por defecto, lo mismo que `isHouseholdHead`. */
  canInvite?: boolean
  /** Miembros vigentes del hogar, incluido el titular; `undefined` si no se pudo leer. */
  householdMemberCount: number | undefined
  /** Solicitudes de invitación pendientes de aprobar. */
  pendingInvitations?: number
  hasPhone: boolean
  /** La persona ya descartó el recordatorio del teléfono. */
  phoneDismissed?: boolean
  device?: DeviceSignals
}

export function computeOnboardingReminders({
  vehicleCount,
  isHouseholdHead,
  canInvite = isHouseholdHead,
  householdMemberCount,
  pendingInvitations = 0,
  hasPhone,
  phoneDismissed = false,
  device,
}: ReminderInput): OnboardingReminder[] {
  const reminders: OnboardingReminder[] = []
  if (vehicleCount === 0) {
    reminders.push({
      id: 'vehicles',
      title: 'Registra tu vehículo',
      detail: 'Así el portón te reconoce por la patente y te abre solo.',
      to: '/vehicles?new=1',
      actionLabel: 'Registrar',
      dismissible: false,
    })
  }
  // Deja de recordarse apenas hay alguien más en el hogar o una solicitud esperando a la administración.
  if (canInvite && householdMemberCount !== undefined && householdMemberCount <= 1 && pendingInvitations === 0) {
    reminders.push({
      id: 'household',
      title: 'Invita a tu familia',
      detail: 'Envía una solicitud por cada persona de tu hogar: la administración la aprueba y cada una recibe su propia cuenta para registrar vehículos y visitas.',
      to: null,
      actionLabel: 'Invitar',
      dismissible: false,
    })
  }
  // El teléfono es opcional: solo se le sugiere al titular (la conserjería lo llama a él) y puede descartarse.
  if (isHouseholdHead && !hasPhone && !phoneDismissed) {
    reminders.push({
      id: 'phone',
      title: 'Agrega tu teléfono',
      detail: 'La conserjería lo usa para avisarte cuando llega alguien.',
      to: '/my-profile',
      actionLabel: 'Agregar',
      dismissible: true,
    })
  }
  // Si este equipo no puede recibir avisos no es un pendiente de la persona: no se recuerda.
  if (device?.notifications === 'pending') {
    reminders.push({
      id: 'device',
      title: 'Instala Vigilia y activa los avisos',
      detail: 'Así te enteras al instante cuando llega una visita o la conserjería te llama, aunque tengas Vigilia cerrada.',
      to: DEVICES_ROUTE,
      actionLabel: 'Activar',
      dismissible: false,
    })
  }
  return reminders
}

// ---------------------------------------------------------------------------------------------
// Recordatorios descartados: se guardan por persona en este navegador
// ---------------------------------------------------------------------------------------------

const DISMISSED_PREFIX = 'vigilia:onboarding-reminder-dismissed:v1:'

export function dismissedReminderKey(userId: string, id: OnboardingReminderId): string {
  return `${DISMISSED_PREFIX}${userId}:${id}`
}

export function isReminderDismissed(userId: string, id: OnboardingReminderId, storage: Storage | null = getStorage()): boolean {
  if (!storage) return false
  try {
    return storage.getItem(dismissedReminderKey(userId, id)) === '1'
  } catch {
    return false
  }
}

export function dismissReminder(userId: string, id: OnboardingReminderId, storage: Storage | null = getStorage()): void {
  if (!storage) return
  try {
    storage.setItem(dismissedReminderKey(userId, id), '1')
  } catch {
    // Sin almacenamiento: el recordatorio vuelve a aparecer en la próxima visita, no pasa nada más.
  }
}
