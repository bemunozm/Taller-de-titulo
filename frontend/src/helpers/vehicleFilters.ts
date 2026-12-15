import { VEHICLE_GROUPS, VEHICLE_SORTS, type ListVehiclesParams, type VehicleGroup, type VehicleSort } from '@/types/index'

/**
 * Estado de la vista de vehículos en la URL, para que un enlace (o recargar) la
 * deje como estaba: `?vehicle=<id>`, `?new=1&plate=`, `?edit=<id>`, `?group=`,
 * `?inactive=1` y `?sort=`.
 */
export const VEHICLE_PARAMS = {
  vehicle: 'vehicle',
  create: 'new',
  edit: 'edit',
  plate: 'plate',
  group: 'group',
  inactive: 'inactive',
  sort: 'sort',
} as const

export const DEFAULT_VEHICLE_SORT: VehicleSort = 'activity'

export interface VehicleFilters {
  /** `null` = todos los grupos. */
  group: VehicleGroup | null
  /** Solo los inactivos. */
  inactive: boolean
  sort: VehicleSort
}

export const DEFAULT_VEHICLE_FILTERS: VehicleFilters = { group: null, inactive: false, sort: DEFAULT_VEHICLE_SORT }

export const SEARCH_MAX_LENGTH = 100

export function isVehicleGroup(value: unknown): value is VehicleGroup {
  return typeof value === 'string' && (VEHICLE_GROUPS as ReadonlyArray<string>).includes(value)
}

export function isVehicleSort(value: unknown): value is VehicleSort {
  return typeof value === 'string' && (VEHICLE_SORTS as ReadonlyArray<string>).includes(value)
}

/** Filtros de la URL; un valor desconocido vuelve al inicial (nunca llega al servidor). */
export function readVehicleFilters(params: URLSearchParams): VehicleFilters {
  const group = params.get(VEHICLE_PARAMS.group)
  const sort = params.get(VEHICLE_PARAMS.sort)
  return {
    group: isVehicleGroup(group) ? group : null,
    inactive: params.get(VEHICLE_PARAMS.inactive) === '1',
    sort: isVehicleSort(sort) ? sort : DEFAULT_VEHICLE_SORT,
  }
}

/** Cambios de URL para los filtros; los valores por defecto se quitan para dejar la URL corta. */
export function vehicleFilterChanges(filters: VehicleFilters): Record<string, string | null> {
  return {
    [VEHICLE_PARAMS.group]: filters.group,
    [VEHICLE_PARAMS.inactive]: filters.inactive ? '1' : null,
    [VEHICLE_PARAMS.sort]: filters.sort === DEFAULT_VEHICLE_SORT ? null : filters.sort,
  }
}

/** Query de `GET /vehicles` (sin paginación): solo los parámetros con valor. */
export function toListParams(filters: VehicleFilters, search: string): ListVehiclesParams {
  const query: ListVehiclesParams = { sort: filters.sort }
  const text = search.trim().slice(0, SEARCH_MAX_LENGTH)
  if (text) query.search = text
  if (filters.group) query.group = filters.group
  if (filters.inactive) query.active = false
  return query
}

export function hasActiveVehicleFilters(filters: VehicleFilters, search: string): boolean {
  return filters.group !== null || filters.inactive || search.trim() !== ''
}
