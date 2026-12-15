import { USER_STATUSES, type ListUsersParams, type UserStatusFilter } from '@/types/userAdmin'

/** Estado de la vista de usuarios en la URL: `?user=`, `?status=`, `?role=`, `?q=`, `?new=1` y `?edit=`. */
export const USER_PARAMS = {
  user: 'user',
  status: 'status',
  role: 'role',
  search: 'q',
  create: 'new',
  edit: 'edit',
} as const

export const USER_SEARCH_MAX_LENGTH = 100
export const USER_PAGE_SIZE = 25

export interface UserFilters {
  status: UserStatusFilter
  /** Id del rol o `null` = todos. */
  role: string | null
}

export const DEFAULT_USER_FILTERS: UserFilters = { status: 'all', role: null }

export function isUserStatusFilter(value: unknown): value is UserStatusFilter {
  return value === 'all' || (typeof value === 'string' && (USER_STATUSES as ReadonlyArray<string>).includes(value))
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Filtros de la URL; un valor desconocido vuelve al inicial (nunca llega al servidor). */
export function readUserFilters(params: URLSearchParams): UserFilters {
  const status = params.get(USER_PARAMS.status)
  const role = params.get(USER_PARAMS.role)
  return {
    status: isUserStatusFilter(status) ? status : 'all',
    role: role !== null && UUID_PATTERN.test(role) ? role : null,
  }
}

/** Texto buscado en la URL, recortado al máximo que acepta el servidor. */
export function readUserSearch(params: URLSearchParams): string {
  return (params.get(USER_PARAMS.search) ?? '').trim().slice(0, USER_SEARCH_MAX_LENGTH)
}

/** Cambios de URL para los filtros; los valores por defecto se quitan para dejarla corta. */
export function userFilterChanges(filters: UserFilters): Record<string, string | null> {
  return {
    [USER_PARAMS.status]: filters.status === 'all' ? null : filters.status,
    [USER_PARAMS.role]: filters.role,
  }
}

/** Query de `GET /users` sin los parámetros vacíos (la página la agrega quien pagina). */
export function toUserListParams(filters: UserFilters, search: string): ListUsersParams {
  const query: ListUsersParams = {}
  const text = search.trim().slice(0, USER_SEARCH_MAX_LENGTH)
  if (text) query.search = text
  if (filters.status !== 'all') query.status = filters.status
  if (filters.role) query.role = filters.role
  return query
}

export function hasActiveUserFilters(filters: UserFilters, search: string): boolean {
  return filters.status !== 'all' || filters.role !== null || search.trim() !== ''
}
