import { canManageUserWithRoles } from '@/helpers/roles'
import { resolveUserStatus } from '@/helpers/userStatus'
import type { UserListItem } from '@/types/userAdmin'

interface RoleWithPermissions {
  id: string
  name: string
  permissions?: ReadonlyArray<{ name: string }> | null
}

export interface UserActionActor {
  id: string | null
  isSuperAdmin: boolean
  /** Nombres de los permisos del actor. */
  permissions: ReadonlyArray<string>
  /** `users.update`: editar, deshabilitar, habilitar y reenviar el correo. */
  canUpdate: boolean
  /** `privacy.manage`: borrar los datos de una cuenta ahora. */
  canErase: boolean
}

export interface UserActions {
  edit: boolean
  disable: boolean
  enable: boolean
  resend: boolean
  erase: boolean
  isSelf: boolean
  /** Por qué falta una acción, para decirlo en el panel (nunca en un tooltip). */
  notice: string | null
}

export const HIERARCHY_NOTICE = 'Tiene permisos que tu cuenta no tiene. Solo alguien con esos permisos puede modificarla.'
export const READ_ONLY_NOTICE = 'Tu cuenta puede ver a las personas, pero no cambiarlas.'
export const SELF_NOTICE = 'Es tu cuenta: no puedes deshabilitarla ni cambiar tus propios roles. Pídeselo a otro administrador.'
export const SELF_SUPER_ADMIN_NOTICE = 'Es tu cuenta: no puedes deshabilitarla.'
export const STAFF_ERASE_NOTICE = 'Es una cuenta de personal del condominio: solo el super administrador puede borrar sus datos.'

/** Una cuenta de personal (puede editar usuarios o ver todo el condominio) solo la anonimiza el super administrador. */
export function isStaffAccount(roles: ReadonlyArray<RoleWithPermissions>, catalog: ReadonlyArray<RoleWithPermissions>): boolean {
  const byId = new Map(catalog.map((role) => [role.id, role]))
  return roles.some((role) => {
    const permissions = (byId.get(role.id) ?? role).permissions ?? []
    return permissions.some((permission) => permission.name === 'users.update' || permission.name === 'condominium.view-all')
  })
}

const NONE: UserActions = { edit: false, disable: false, enable: false, resend: false, erase: false, isSelf: false, notice: null }

/**
 * Qué puede hacer el actor con una cuenta: los mismos permisos y reglas de
 * rango que valida el servidor, para no ofrecer lo que va a rechazar. `catalog`
 * (`GET /roles`) completa los permisos de los roles que llegan sin ellos; si
 * aun así faltan, la acción se ofrece y decide el servidor.
 */
export function getUserActions(
  target: Pick<UserListItem, 'id' | 'status' | 'emailVerified' | 'deletedAt' | 'anonymizedAt' | 'roles'>,
  actor: UserActionActor,
  catalog: ReadonlyArray<RoleWithPermissions> = [],
): UserActions {
  const status = resolveUserStatus(target)
  if (status === 'anonymized') return NONE

  const isSelf = actor.id !== null && actor.id === target.id
  if (!actor.canUpdate) return { ...NONE, isSelf, notice: READ_ONLY_NOTICE }

  const roles = target.roles ?? []
  const manageable = canManageUserWithRoles(roles, { isSuperAdmin: actor.isSuperAdmin, permissions: actor.permissions }, catalog)
  if (!manageable) return { ...NONE, isSelf, notice: HIERARCHY_NOTICE }

  const staffBlocksErase = actor.canErase && !actor.isSuperAdmin && isStaffAccount(roles, catalog)
  let notice: string | null = null
  if (isSelf) notice = actor.isSuperAdmin ? SELF_SUPER_ADMIN_NOTICE : SELF_NOTICE
  else if (status === 'disabled' && staffBlocksErase) notice = STAFF_ERASE_NOTICE

  return {
    // Una cuenta deshabilitada se habilita primero: el diseño no la deja editar.
    edit: status !== 'disabled',
    disable: !isSelf && (status === 'active' || status === 'pending'),
    enable: status === 'disabled',
    resend: status === 'pending',
    erase: status === 'disabled' && actor.canErase && !isSelf && !staffBlocksErase,
    isSelf,
    notice,
  }
}

/** ¿Alguna acción disponible? */
export function hasAnyUserAction(actions: UserActions): boolean {
  return actions.edit || actions.disable || actions.enable || actions.resend || actions.erase
}
