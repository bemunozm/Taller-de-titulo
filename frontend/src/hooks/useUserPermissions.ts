import { useQuery } from '@tanstack/react-query'
import { listRoles } from '@/api/RoleAPI'
import { getUserActions, type UserActionActor, type UserActions } from '@/helpers/userActions'
import { usePermissions } from '@/hooks/usePermissions'
import type { Role } from '@/types/index'
import type { UserListItem } from '@/types/userAdmin'

export const ROLES_QUERY_KEY = ['roles'] as const
const NO_ROLES: Role[] = []

export interface UserPermissions {
  /** `users.read` */
  canRead: boolean
  /** `users.create` */
  canCreate: boolean
  /** `users.update`: editar, deshabilitar, habilitar y reenviar el correo. */
  canUpdate: boolean
  /** `privacy.manage`: borrar los datos de una cuenta deshabilitada. */
  canErase: boolean
  isSuperAdmin: boolean
  viewerId: string | null
  /** Nombres de los permisos del actor. */
  permissions: ReadonlyArray<string>
  /** Roles reales de `GET /roles` (con permisos); vacío si el actor no puede leerlos. */
  roles: ReadonlyArray<Role>
  /** Qué puede hacer el actor con una cuenta concreta. */
  actionsFor: (target: UserListItem) => UserActions
}

/** Permisos de usuarios del actor: los mismos que valida el servidor, sin mirar nombres de rol. */
export function useUserPermissions(): UserPermissions {
  const { hasPermission, isSuperAdmin, userPermissions, user } = usePermissions()
  const canListRoles = isSuperAdmin || hasPermission('roles.read')
  const rolesQuery = useQuery({ queryKey: ROLES_QUERY_KEY, queryFn: listRoles, enabled: canListRoles, staleTime: 60_000 })
  const roles = rolesQuery.data ?? NO_ROLES

  const actor: UserActionActor = {
    id: user?.id ?? null,
    isSuperAdmin,
    permissions: userPermissions ?? [],
    canUpdate: hasPermission('users.update'),
    canErase: hasPermission('privacy.manage'),
  }

  return {
    canRead: hasPermission('users.read'),
    canCreate: hasPermission('users.create'),
    canUpdate: actor.canUpdate,
    canErase: actor.canErase,
    isSuperAdmin,
    viewerId: actor.id,
    permissions: actor.permissions,
    roles,
    actionsFor: (target) => getUserActions(target, actor, roles),
  }
}
