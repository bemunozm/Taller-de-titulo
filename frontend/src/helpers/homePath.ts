/** Landing pública: es el destino de quien no tiene sesión. */
export const LANDING_PATH = '/'
/** Panel administrativo (ruta protegida con `ADMIN_DASHBOARD_PERMISSION`). */
export const ADMIN_DASHBOARD_PATH = '/dashboard'
/** Vista de cámaras (ruta protegida con `CAMERA_PERMISSIONS`): el panel del Conserje y de Seguridad. */
export const CAMERAS_PATH = '/cameras'
/** Inicio del residente: ruta sin permiso, siempre accesible con sesión. */
export const RESIDENT_DASHBOARD_PATH = '/resident'
/** Configuración guiada de un residente nuevo; se muestra antes de su panel hasta que la termina. */
export const ONBOARDING_PATH = '/welcome'

export const ADMIN_DASHBOARD_PERMISSION = 'admin.dashboard'
/** Ver todo el condominio y no solo la propia familia (lo tiene el personal; el Residente no). */
export const VIEW_ALL_PERMISSION = 'condominium.view-all'
/** Los mismos que exige la ruta `/cameras` en el router (basta uno). */
export const CAMERA_PERMISSIONS: ReadonlyArray<string> = ['cameras.read', 'cameras.view-stream', 'streams.read']

interface HomePathUser {
  roles?: ReadonlyArray<{ permissions?: ReadonlyArray<{ name: string }> | null }> | null
  /** `null`: el onboarding está pendiente. `undefined` (backend antiguo): no hay onboarding. */
  onboardingCompletedAt?: string | null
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
 * - sin sesión → la landing pública.
 */
export function homePathFor(user: HomePathUser | null | undefined): string {
  if (!user) return LANDING_PATH
  if (needsOnboarding(user)) return ONBOARDING_PATH
  return naturalPathFor(user)
}
