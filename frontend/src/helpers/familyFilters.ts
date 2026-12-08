import { FAMILY_STATUSES, type FamilyStatus, type ListFamiliesParams } from '@/types/index'

/**
 * Estado de la vista de familias en la URL: `?family=<id>`, `?status=`, `?q=`, `?new=1` (con `?unit=<id>`
 * para crearla ya en una unidad) y `?edit=<id>`.
 */
export const FAMILY_PARAMS = {
  family: 'family',
  status: 'status',
  search: 'q',
  create: 'new',
  unit: 'unit',
  edit: 'edit',
} as const

export const DEFAULT_FAMILY_STATUS: FamilyStatus = 'all'
export const FAMILY_PAGE_SIZE = 25
export const FAMILY_SEARCH_MAX_LENGTH = 100

export function isFamilyStatus(value: unknown): value is FamilyStatus {
  return typeof value === 'string' && (FAMILY_STATUSES as ReadonlyArray<string>).includes(value)
}

export function readFamilyStatus(params: URLSearchParams): FamilyStatus {
  const value = params.get(FAMILY_PARAMS.status)
  return isFamilyStatus(value) ? value : DEFAULT_FAMILY_STATUS
}

export function readFamilySearch(params: URLSearchParams): string {
  return (params.get(FAMILY_PARAMS.search) ?? '').slice(0, FAMILY_SEARCH_MAX_LENGTH)
}

export function familyStatusChanges(status: FamilyStatus): Record<string, string | null> {
  return { [FAMILY_PARAMS.status]: status === DEFAULT_FAMILY_STATUS ? null : status }
}

export function toFamilyListParams(status: FamilyStatus, search: string): ListFamiliesParams {
  const params: ListFamiliesParams = { status }
  const text = search.trim().slice(0, FAMILY_SEARCH_MAX_LENGTH)
  if (text) params.search = text
  return params
}

export function hasActiveFamilyFilters(status: FamilyStatus, search: string): boolean {
  return status !== DEFAULT_FAMILY_STATUS || search.trim() !== ''
}

export type FamilyState = 'deleted' | 'inactive' | 'active'

export function getFamilyState(family: { active: boolean; deletedAt?: string | null }): FamilyState {
  if (family.deletedAt) return 'deleted'
  return family.active ? 'active' : 'inactive'
}
