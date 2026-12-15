import { useQuery } from '@tanstack/react-query'
import { getMyFamily } from '@/api/FamilyAPI'

/** Cuelga de `['family']`: toda acción sobre familias (`invalidateHousehold`) la refresca. */
export const MY_HOUSEHOLD_KEY = ['family', 'mine'] as const

/** El hogar de quien tiene la sesión (`GET /families/mine`); `data` es `null` si no tiene familia. */
export function useMyHousehold(enabled = true) {
  return useQuery({ queryKey: MY_HOUSEHOLD_KEY, queryFn: getMyFamily, enabled, retry: false })
}
