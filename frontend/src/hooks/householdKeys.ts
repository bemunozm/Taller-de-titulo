import type { QueryClient } from '@tanstack/react-query'
import { USERS_KEY } from '@/hooks/useUserList'
import type { ListFamiliesParams, ListUnitsParams } from '@/types/index'

/** Prefijo común: `invalidateQueries({ queryKey: UNITS_KEY })` refresca lista, detalles y disponibles. */
export const UNITS_KEY = ['units'] as const
export const unitListKey = (params: ListUnitsParams) => [...UNITS_KEY, 'list', params] as const
export const unitDetailKey = (id: string) => [...UNITS_KEY, 'detail', id] as const
export const availableUnitsKey = [...UNITS_KEY, 'available'] as const

export const FAMILIES_KEY = ['families'] as const
export const familyListKey = (params: ListFamiliesParams) => [...FAMILIES_KEY, 'list', params] as const
export const familyDetailKey = (id: string) => [...FAMILIES_KEY, 'detail', id] as const
/** Solicitudes de invitación al hogar (administración): cuelgan de `['families']`, así `invalidateHousehold` las refresca. */
export const INVITATIONS_KEY = [...FAMILIES_KEY, 'invitations'] as const
export const invitationListKey = (status: string | null) => [...INVITATIONS_KEY, 'list', status] as const
export const PENDING_INVITATIONS_COUNT_KEY = [...INVITATIONS_KEY, 'pending-count'] as const
export const availableUsersKey = (search: string) => [...FAMILIES_KEY, 'available-users', search] as const

/**
 * Asignar, quitar o desactivar una familia, mover miembros, cambiar una unidad o dar de baja a una persona cambia
 * a la vez las listas de unidades, familias y usuarios, sus conteos, las unidades disponibles y las filas de la
 * portada de Configuración.
 */
export function invalidateHousehold(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: UNITS_KEY }),
    queryClient.invalidateQueries({ queryKey: FAMILIES_KEY }),
    // "Mi familia" del residente guarda su detalle con otra clave.
    queryClient.invalidateQueries({ queryKey: ['family'] }),
    // La familia de cada persona y su estado (listado y detalle de Usuarios) cambian al mover o dar de baja.
    queryClient.invalidateQueries({ queryKey: USERS_KEY }),
    queryClient.invalidateQueries({ queryKey: ['settings-summary', 'units'] }),
    queryClient.invalidateQueries({ queryKey: ['settings-summary', 'families'] }),
    queryClient.invalidateQueries({ queryKey: ['settings-summary', 'users'] }),
  ])
}
