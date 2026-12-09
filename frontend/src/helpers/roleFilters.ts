import type { RoleTypeFilter } from '@/types/roles'

/** Estado de la vista de roles en la URL: `?role=`, `?type=`, `?q=`, `?new=1`, `?edit=` y `?from=` (duplicar). */
export const ROLE_PARAMS = {
  role: 'role',
  type: 'type',
  search: 'q',
  create: 'new',
  edit: 'edit',
  from: 'from',
} as const

export const ROLE_SEARCH_MAX_LENGTH = 100
export const DEFAULT_ROLE_TYPE: RoleTypeFilter = 'all'

const ROLE_TYPES: ReadonlyArray<RoleTypeFilter> = ['all', 'system', 'custom', 'deleted']

export function isRoleTypeFilter(value: unknown): value is RoleTypeFilter {
  return typeof value === 'string' && (ROLE_TYPES as ReadonlyArray<string>).includes(value)
}

/** Tipo de la URL; un valor desconocido vuelve a "todos". */
export function readRoleType(params: URLSearchParams): RoleTypeFilter {
  const value = params.get(ROLE_PARAMS.type)
  return isRoleTypeFilter(value) ? value : DEFAULT_ROLE_TYPE
}

/** Texto buscado en la URL, recortado al máximo. */
export function readRoleSearch(params: URLSearchParams): string {
  return (params.get(ROLE_PARAMS.search) ?? '').trim().slice(0, ROLE_SEARCH_MAX_LENGTH)
}

/** Cambios de URL para el tipo; "todos" se quita para dejarla corta. */
export function roleTypeChanges(type: RoleTypeFilter): Record<string, string | null> {
  return { [ROLE_PARAMS.type]: type === DEFAULT_ROLE_TYPE ? null : type }
}

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
}

interface FilterableRole {
  name: string
  description: string | null
  isSystem: boolean
}

/**
 * Filtra en el cliente (son pocas filas y el servidor no pagina). "Eliminados" no filtra por tipo: quien
 * llama le pasa la lista de eliminados.
 */
export function filterRoles<T extends FilterableRole>(roles: ReadonlyArray<T>, type: RoleTypeFilter, search: string): T[] {
  const needle = normalize(search)
  return roles.filter((role) => {
    if (type === 'system' && !role.isSystem) return false
    if (type === 'custom' && role.isSystem) return false
    if (!needle) return true
    return normalize(`${role.name} ${role.description ?? ''}`).includes(needle)
  })
}

export interface RoleCounts {
  all: number
  system: number
  custom: number
  /** `undefined` mientras llega (o si no se pudo cargar). */
  deleted: number | undefined
}

export function countRoles(active: ReadonlyArray<{ isSystem: boolean }>, deleted: number | undefined): RoleCounts {
  const system = active.filter((role) => role.isSystem).length
  return { all: active.length, system, custom: active.length - system, deleted }
}
