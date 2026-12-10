/** Landing pública: es el destino de quien no tiene sesión. */
export const LANDING_PATH = '/'
/** Panel administrativo (ruta protegida con `ADMIN_DASHBOARD_PERMISSION`). */
export const ADMIN_DASHBOARD_PATH = '/dashboard'
/** Vista de cámaras (ruta protegida con `CAMERA_PERMISSIONS`): el panel del Conserje y de Seguridad. */
export const CAMERAS_PATH = '/cameras'
/** Panel del residente: ruta sin permiso, siempre accesible con sesión. */
export const RESIDENT_DASHBOARD_PATH = '/resident'
/** Configuración guiada de un residente nuevo; se muestra antes de su panel hasta que la termina. */
export const ONBOARDING_PATH = '/welcome'

export const ADMIN_DASHBOARD_PERMISSION = 'admin.dashboard'
/** Los mismos que exige la ruta `/cameras` en el router (basta uno). */
export const CAMERA_PERMISSIONS: ReadonlyArray<string> = ['cameras.read', 'cameras.view-stream', 'streams.read']
/**
 * Trabajo de portería (Conserje, Seguridad): quien registra ingresos o valida pases. El Residente también puede
 * ver cámaras, así que el permiso de cámaras por sí solo no distingue al personal.
 */
export const GATE_DESK_PERMISSIONS: ReadonlyArray<string> = ['visits.check-in', 'visits.validate-qr']
/** Permiso propio de quien vive en un hogar del condominio (rol Residente). */
export const HOUSEHOLD_MEMBER_PERMISSION = 'families.invite-own-member'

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
  const seesCameras = CAMERA_PERMISSIONS.some((permission) => granted.has(permission))
  // El personal de portería va a cámaras aunque también viva en el condominio.
  if (seesCameras && GATE_DESK_PERMISSIONS.some((permission) => granted.has(permission))) return CAMERAS_PATH
  // El Residente real también tiene permisos de cámaras: su inicio es su panel, no la vista de cámaras.
  if (granted.has(HOUSEHOLD_MEMBER_PERMISSION)) return RESIDENT_DASHBOARD_PATH
  if (seesCameras) return CAMERAS_PATH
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
 * - portería (Conserje, Seguridad: cámaras + registrar ingresos o validar pases) → `/cameras`
 * - quien vive en un hogar (Residente, aunque también pueda ver cámaras) → `/resident`
 * - solo cámaras, sin lo anterior → `/cameras`
 * - cualquier otro con sesión → `/resident`, que no exige permiso:
 *   así un usuario sin permisos nunca rebota en una ruta que lo rechace. Mientras no termine su
 *   configuración inicial (`onboardingCompletedAt` en `null`) → `/welcome`.
 * - sin sesión → la landing pública.
 */
export function homePathFor(user: HomePathUser | null | undefined): string {
  if (!user) return LANDING_PATH
  if (needsOnboarding(user)) return ONBOARDING_PATH
  return naturalPathFor(user)
}
