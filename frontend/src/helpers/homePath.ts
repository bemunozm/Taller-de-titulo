/** Landing pública: es el destino de quien no tiene sesión. */
export const LANDING_PATH = '/'
/** Panel administrativo (ruta protegida con `ADMIN_DASHBOARD_PERMISSION`). */
export const ADMIN_DASHBOARD_PATH = '/dashboard'
/** Vista de cámaras (ruta protegida con `CAMERA_PERMISSIONS`): el panel del Conserje y de Seguridad. */
export const CAMERAS_PATH = '/cameras'
/** Panel del residente: ruta sin permiso, siempre accesible con sesión. */
export const RESIDENT_DASHBOARD_PATH = '/resident'

export const ADMIN_DASHBOARD_PERMISSION = 'admin.dashboard'
/** Los mismos que exige la ruta `/cameras` en el router (basta uno). */
export const CAMERA_PERMISSIONS: ReadonlyArray<string> = ['cameras.read', 'cameras.view-stream', 'streams.read']

interface HomePathUser {
  roles?: ReadonlyArray<{ permissions?: ReadonlyArray<{ name: string }> | null }> | null
}

/**
 * Destino "Inicio" de un usuario según sus permisos (la misma fuente que
 * `ProtectedRoute`/`Protected`, no nombres de rol):
 *
 * - `admin.dashboard` (Super Administrador, Administrador, Desarrollador) → `/dashboard`
 * - cámaras (Conserje, Seguridad) → `/cameras`
 * - cualquier otro con sesión (Residente) → `/resident`, que no exige permiso:
 *   así un usuario sin permisos nunca rebota en una ruta que lo rechace.
 * - sin sesión → la landing pública.
 */
export function homePathFor(user: HomePathUser | null | undefined): string {
  if (!user) return LANDING_PATH

  const granted = new Set<string>()
  for (const role of user.roles ?? []) {
    for (const permission of role.permissions ?? []) {
      granted.add(permission.name)
    }
  }

  if (granted.has(ADMIN_DASHBOARD_PERMISSION)) return ADMIN_DASHBOARD_PATH
  if (CAMERA_PERMISSIONS.some((permission) => granted.has(permission))) return CAMERAS_PATH
  return RESIDENT_DASHBOARD_PATH
}
