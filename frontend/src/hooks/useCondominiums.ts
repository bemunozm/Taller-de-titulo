import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { listCondominiums } from '@/api/OnboardingAPI'
import type { CondominiumOption } from '@/types/index'

export const CONDOMINIUMS_QUERY_KEY = ['condominiums'] as const

/**
 * Condominios de la plataforma (solo super-admin). Comparte caché con
 * `CondominiumSelect`: usar ambos en la misma pantalla hace una sola petición.
 * `enabled: false` evita pedir la lista a quien no es super-admin.
 */
export function useCondominiums(enabled = true): UseQueryResult<CondominiumOption[]> {
  return useQuery({
    queryKey: CONDOMINIUMS_QUERY_KEY,
    queryFn: listCondominiums,
    staleTime: 5 * 60_000,
    enabled,
  })
}
