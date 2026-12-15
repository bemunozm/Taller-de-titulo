import { visibleUserEmail } from '@/helpers/userDisplay'
import { resolveUserStatus } from '@/helpers/userStatus'
import type { UserListItem } from '@/types/userAdmin'

export const NO_ROLES_TEXT = 'Sin roles'
export const NO_FAMILY_TEXT = 'Sin familia'
export const NO_UNIT_TEXT = 'Sin unidad'
export const PLATFORM_ACCOUNT_TEXT = 'Plataforma'

export function userRolesText(user: Pick<UserListItem, 'roles'>): string {
  const names = (user.roles ?? []).map((role) => role.name)
  return names.length > 0 ? names.join(', ') : NO_ROLES_TEXT
}

export interface UserHouse {
  /** "Familia Rojas Pérez" o "Sin familia". */
  family: string
  /** "Casa 14" / "Sin unidad"; `null` si no tiene familia (no hay de qué hablar). */
  unit: string | null
  hasFamily: boolean
}

export function describeUserHouse(user: Pick<UserListItem, 'family'>): UserHouse {
  if (!user.family) return { family: NO_FAMILY_TEXT, unit: null, hasFamily: false }
  return { family: user.family.name, unit: user.family.unit?.identifier ?? NO_UNIT_TEXT, hasFamily: true }
}

/** Condominio de la cuenta (solo lo trae el super administrador); `null` si no se informa. */
export function describeOrganization(user: Pick<UserListItem, 'organization'>): string | null {
  if (user.organization === undefined) return null
  return user.organization?.name ?? PLATFORM_ACCOUNT_TEXT
}

/** Segunda línea de la fila: el correo; en una cuenta anonimizada, que sus datos se borraron. */
export function userSecondaryLine(user: Pick<UserListItem, 'email' | 'status' | 'emailVerified' | 'deletedAt' | 'anonymizedAt'>): string {
  if (resolveUserStatus(user) === 'anonymized') return 'Sus datos se borraron'
  return visibleUserEmail(user.email) ?? ''
}

/** "Residente · Familia Rojas Pérez · Casa 14": la línea de la fila en celular. */
export function userCompactSubtitle(user: UserListItem): string {
  if (resolveUserStatus(user) === 'anonymized') return 'Sus datos se borraron'
  const house = describeUserHouse(user)
  return [userRolesText(user), house.family, house.unit, describeOrganization(user)].filter((part): part is string => !!part).join(' · ')
}

/** Ruta de Familias y parámetro con el que abre el detalle de una familia. */
export const FAMILIES_PATH = '/settings/families'
export const FAMILY_PARAM = 'family'

/** Enlace a la familia de la cuenta ("Ver la familia"); `null` si no tiene. */
export function familyLinkFor(user: Pick<UserListItem, 'family'>): string | null {
  return user.family ? `${FAMILIES_PATH}?${FAMILY_PARAM}=${encodeURIComponent(user.family.id)}` : null
}
