import { isSuperAdmin } from '@/helpers/roles'

/** Permiso que habilita la apertura manual del portón y la puerta. */
export const MANUAL_OPEN_PERMISSION = 'access.manual-open'

/**
 * Requisitos de acceso con las mismas semánticas que `Protected` y
 * `ProtectedRoute` (todo lo indicado debe cumplirse). Es la versión pura, para
 * decidir fuera del árbol de React qué entradas de navegación ve una persona.
 */
export interface AccessRequirement {
  permission?: string
  /** Basta uno. */
  anyPermission?: ReadonlyArray<string>
  /** Deben estar todos. */
  allPermissions?: ReadonlyArray<string>
  role?: string
  /** Basta uno. */
  anyRole?: ReadonlyArray<string>
  superAdminOnly?: boolean
}

export interface AccessUser {
  roles?: ReadonlyArray<{ name: string; permissions?: ReadonlyArray<{ name: string }> | null }> | null
}

export function collectPermissions(user: AccessUser | null | undefined): ReadonlySet<string> {
  const granted = new Set<string>()
  for (const role of user?.roles ?? []) {
    for (const permission of role.permissions ?? []) {
      granted.add(permission.name)
    }
  }
  return granted
}

export function userHasPermission(user: AccessUser | null | undefined, permission: string): boolean {
  return collectPermissions(user).has(permission)
}

export function meetsAccessRequirement(
  user: AccessUser | null | undefined,
  requirement: AccessRequirement = {},
): boolean {
  if (!user) return false

  const permissions = collectPermissions(user)
  const roleNames = new Set((user.roles ?? []).map((role) => role.name))

  if (requirement.permission && !permissions.has(requirement.permission)) return false
  if (requirement.anyPermission && !requirement.anyPermission.some((name) => permissions.has(name))) return false
  if (requirement.allPermissions && !requirement.allPermissions.every((name) => permissions.has(name))) return false
  if (requirement.role && !roleNames.has(requirement.role)) return false
  if (requirement.anyRole && !requirement.anyRole.some((name) => roleNames.has(name))) return false
  if (requirement.superAdminOnly && !isSuperAdmin(user)) return false

  return true
}
