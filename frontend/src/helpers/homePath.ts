/** Inicio de sesión: es el destino de quien no tiene sesión (no hay landing pública). */
export const LOGIN_PATH = '/auth/login'
/** Panel administrativo (ruta protegida con `ADMIN_DASHBOARD_PERMISSION`). */
export const ADMIN_DASHBOARD_PATH = '/dashboard'
/** Vista de cámaras (ruta protegida con `CAMERA_PERMISSIONS`): el panel del Conserje y de Seguridad. */
export const CAMERAS_PATH = '/cameras'
/** Inicio del residente: ruta sin permiso, siempre accesible con sesión. */
export const RESIDENT_DASHBOARD_PATH = '/resident'
/** Configuración guiada de un residente nuevo; se muestra antes de su panel hasta que la termina. */
export const ONBOARDING_PATH = '/welcome'
/** Pantalla "La política cambió": se muestra antes de cualquier ruta protegida mientras la política vigente no esté aceptada. */
export const POLICY_UPDATE_PATH = '/policy-update'

/** Mi perfil: es lo único que deja ver la compuerta de la política a un residente que aún no la acepta (ejercer sus derechos). */
export const PROFILE_PATH = '/my-profile'

export const ADMIN_DASHBOARD_PERMISSION = 'admin.dashboard'
/** Ver todo el condominio y no solo la propia familia (lo tiene el personal; el Residente no). */
export const VIEW_ALL_PERMISSION = 'condominium.view-all'
/** Los mismos que exige la ruta `/cameras` en el router (basta uno). */
export const CAMERA_PERMISSIONS: ReadonlyArray<string> = ['cameras.read', 'cameras.view-stream', 'streams.read']

interface HomePathUser {
  roles?: ReadonlyArray<{ permissions?: ReadonlyArray<{ name: string }> | null }> | null
  /** `null`: el onboarding está pendiente. `undefined` (backend antiguo): no hay onboarding. */
  onboardingCompletedAt?: string | null
  /** Versión de la política que la persona aceptó (`null`: nunca aceptó; `undefined`: el servidor no lo informó). */
  privacyPolicyAcceptedVersion?: string | null
  /** Versión vigente según el servidor; si falta (respuesta vieja o incompleta) no se bloquea a nadie. */
  currentPrivacyPolicyVersion?: string
  /** Lo mismo para los términos de uso (`null`: nunca los aceptó; `undefined`: el servidor no lo informó). */
  termsAcceptedVersion?: string | null
  currentTermsVersion?: string
}

/** Destino natural según los permisos, sin considerar el onboarding. */
function naturalPathFor(user: HomePathUser): string {
  const granted = new Set<string>()
  for (const role of user.roles ?? []) {
    for (const permission of role.permissions ?? []) {
      granted.add(permission.name)
    }
  }

  if (granted.has(ADMIN_DASHBOARD_PERMISSION)) return ADMIN_DASHBOARD_PATH
  // El Residente también tiene permisos de cámaras: esta regla va antes que la de cámaras.
  if (!granted.has(VIEW_ALL_PERMISSION)) return RESIDENT_DASHBOARD_PATH
  if (CAMERA_PERMISSIONS.some((permission) => granted.has(permission))) return CAMERAS_PATH
  return RESIDENT_DASHBOARD_PATH
}

/**
 * ¿Hay que mandar a esta persona a la configuración guiada? Solo si su destino natural es el panel del
 * residente y el servidor dice explícitamente que no la terminó (`null`). Los demás roles no se ven
 * afectados, y un backend que aún no informa el campo (`undefined`) tampoco.
 */
export function needsOnboarding(user: HomePathUser | null | undefined): boolean {
  if (!user) return false
  return user.onboardingCompletedAt === null && naturalPathFor(user) === RESIDENT_DASHBOARD_PATH
}

/**
 * ¿Hay que pedirle que acepte la política y los términos vigentes antes de seguir? Sí si la versión que aceptó de
 * cualquiera de los dos es distinta de la vigente (o nunca aceptó), salvo que le falte el asistente: el residente que aún lo debe hacer acepta la política en
 * su paso "Privacidad". Si el servidor no informa la versión vigente o la aceptada (respuesta vieja o incompleta)
 * no se bloquea: ante la duda, la persona sigue.
 */
export function needsPolicyAcceptance(user: HomePathUser | null | undefined): boolean {
  if (!user) return false
  if (needsOnboarding(user)) return false
  return isOutdated(user.privacyPolicyAcceptedVersion, user.currentPrivacyPolicyVersion) ||
    isOutdated(user.termsAcceptedVersion, user.currentTermsVersion)
}

/** Con la versión vigente o la aceptada sin informar (respuesta vieja o incompleta), no se bloquea: ante la duda, sigue. */
function isOutdated(accepted: string | null | undefined, current: string | undefined): boolean {
  if (!current || accepted === undefined) return false
  return accepted !== current
}

/** `/policy-update` puede estar pendiente para cualquiera; qué hace la app con eso depende del tipo de cuenta. */
export type PolicyAcceptanceMode = 'none' | 'blocking' | 'notice'

/**
 * Cómo afecta la política pendiente a esta cuenta:
 * - `none`: no hay nada pendiente.
 * - `blocking`: es residente (su destino natural es `/resident`, la misma noción de `needsOnboarding`) y debe
 *   aceptar antes de usar la app; solo ve la pantalla de la política y, para ejercer sus derechos, su perfil.
 * - `notice`: es personal (administrador, conserje, seguridad, etc.): nunca se redirige, solo ve un aviso.
 */
export function policyAcceptanceMode(user: HomePathUser | null | undefined): PolicyAcceptanceMode {
  if (!user || !needsPolicyAcceptance(user)) return 'none'
  return naturalPathFor(user) === RESIDENT_DASHBOARD_PATH ? 'blocking' : 'notice'
}

/** ¿La política pendiente bloquea el uso de la app a esta cuenta? Solo a los residentes. */
export function isPolicyBlocking(user: HomePathUser | null | undefined): boolean {
  return policyAcceptanceMode(user) === 'blocking'
}

/**
 * Destino "Inicio" de un usuario según sus permisos (la misma fuente que
 * `ProtectedRoute`/`Protected`, no nombres de rol):
 *
 * - `admin.dashboard` (Super Administrador, Administrador, Desarrollador) → `/dashboard`
 * - no ve todo el condominio (Residente, tenga o no familia: sin casa verá "Aún no tienes una casa
 *   asignada") → `/resident`. El Residente también tiene permisos de cámaras, por eso esta regla va
 *   antes que la de cámaras.
 * - cámaras (Conserje, Seguridad: ven todo el condominio) → `/cameras`
 * - cualquier otro con sesión → `/resident`, que no exige permiso:
 *   así un usuario sin permisos nunca rebota en una ruta que lo rechace.
 * - un destino `/resident` con la configuración inicial pendiente (`onboardingCompletedAt` en `null`) → `/welcome`.
 * - sin sesión → el inicio de sesión.
 */
export function homePathFor(user: HomePathUser | null | undefined): string {
  if (!user) return LOGIN_PATH
  if (needsOnboarding(user)) return ONBOARDING_PATH
  return naturalPathFor(user)
}
