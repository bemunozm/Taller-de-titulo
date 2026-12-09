import { z } from 'zod'
import { ApiError } from '@/helpers/httpErrors'
import { offerablePermissionIds } from '@/helpers/permissionCatalog'
import type { RolePayload, RoleView } from '@/types/roles'

/** Límites del servidor (contrato de roles): el formulario valida exactamente lo mismo. */
export const ROLE_LIMITS = { name: 100, description: 255 } as const

export const NAME_REQUIRED_MESSAGE = 'Escribe el nombre del rol.'
export const DUPLICATE_NAME_MESSAGE = 'Ya existe un rol con ese nombre.'

export const roleFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, NAME_REQUIRED_MESSAGE)
    .max(ROLE_LIMITS.name, `El nombre no puede tener más de ${ROLE_LIMITS.name} caracteres.`),
  description: z.string().trim().max(ROLE_LIMITS.description, `La descripción no puede tener más de ${ROLE_LIMITS.description} caracteres.`),
  /** Rol del que se parte al crear; vacío = en blanco. */
  baseRoleId: z.string(),
  permissionIds: z.array(z.string()),
})

export type RoleFormValues = z.infer<typeof roleFormSchema>

/** Siempre en el mismo orden: así "marcar y desmarcar" no deja el formulario como modificado. */
export function sortIds(ids: ReadonlyArray<string>): string[] {
  return Array.from(new Set(ids)).sort()
}

/** Los permisos de plataforma no se ofrecen en el formulario: el servidor los rechaza en un rol personalizado. */
export function offerableIdsOf(role: Pick<RoleView, 'permissions'>): string[] {
  return sortIds(offerablePermissionIds(role.permissions))
}

export function emptyRoleForm(): RoleFormValues {
  return { name: '', description: '', baseRoleId: '', permissionIds: [] }
}

export function roleToFormValues(role: RoleView): RoleFormValues {
  return {
    name: role.name,
    description: role.description ?? '',
    baseRoleId: '',
    permissionIds: offerableIdsOf(role),
  }
}

/** Crear partiendo de otro rol: con sus permisos marcados y sin su nombre ni su descripción. */
export function baseRoleToFormValues(base: RoleView): RoleFormValues {
  return { name: '', description: '', baseRoleId: base.id, permissionIds: offerableIdsOf(base) }
}

export function sameSelection(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false
  const left = sortIds(a)
  const right = sortIds(b)
  return left.every((id, index) => id === right[index])
}

/**
 * Cuerpo de la llamada. Al crear siempre van los permisos. Al editar solo si cambiaron: así un rol personalizado
 * antiguo con permisos de plataforma (que el formulario no muestra) no los pierde por cambiar solo el nombre.
 */
export function toRolePayload(values: RoleFormValues, original: RoleFormValues | null): RolePayload {
  const name = values.name.trim()
  const description = values.description.trim()
  if (original === null) {
    return { name, ...(description ? { description } : {}), permissionIds: sortIds(values.permissionIds) }
  }
  const payload: RolePayload = { name, description }
  if (!sameSelection(values.permissionIds, original.permissionIds)) payload.permissionIds = sortIds(values.permissionIds)
  return payload
}

/** El servidor rechazó el nombre porque ya lo tiene otro rol activo (400 al guardar). */
export function isDuplicateNameError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 400 && /ya existe un rol/i.test(error.message)
}
