import { UNIT_STATUSES, type ListUnitsParams, type UnitStatus } from '@/types/index'

/**
 * Estado de la vista de unidades en la URL, para que un enlace (o recargar) la deje como estaba:
 * `?unit=<id>`, `?status=`, `?q=`, `?new=1`, `?edit=<id>` y `?bulk=1`.
 */
export const UNIT_PARAMS = {
  unit: 'unit',
  status: 'status',
  search: 'q',
  create: 'new',
  edit: 'edit',
  bulk: 'bulk',
} as const

export const DEFAULT_UNIT_STATUS: UnitStatus = 'all'
export const UNIT_PAGE_SIZE = 25
export const UNIT_SEARCH_MAX_LENGTH = 100

export function isUnitStatus(value: unknown): value is UnitStatus {
  return typeof value === 'string' && (UNIT_STATUSES as ReadonlyArray<string>).includes(value)
}

/** Estado de la URL; un valor desconocido vuelve a "Todas" (nunca llega al servidor). */
export function readUnitStatus(params: URLSearchParams): UnitStatus {
  const value = params.get(UNIT_PARAMS.status)
  return isUnitStatus(value) ? value : DEFAULT_UNIT_STATUS
}

export function readUnitSearch(params: URLSearchParams): string {
  return (params.get(UNIT_PARAMS.search) ?? '').slice(0, UNIT_SEARCH_MAX_LENGTH)
}

/** Cambio de URL para el estado; el valor por defecto se quita para dejar la URL corta. */
export function unitStatusChanges(status: UnitStatus): Record<string, string | null> {
  return { [UNIT_PARAMS.status]: status === DEFAULT_UNIT_STATUS ? null : status }
}

/** Query de `GET /units` (sin página): solo los parámetros con valor. */
export function toUnitListParams(status: UnitStatus, search: string): ListUnitsParams {
  const params: ListUnitsParams = { status }
  const text = search.trim().slice(0, UNIT_SEARCH_MAX_LENGTH)
  if (text) params.search = text
  return params
}

export function hasActiveUnitFilters(status: UnitStatus, search: string): boolean {
  return status !== DEFAULT_UNIT_STATUS || search.trim() !== ''
}
