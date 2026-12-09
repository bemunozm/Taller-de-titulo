import { keepPreviousData, useQuery } from '@tanstack/react-query'
import DashboardAPI from '@/api/DashboardAPI'
import { chileDayKey } from '@/helpers/chileTime'
import { resolveMetricsRange, type MetricsRangeInput } from '@/helpers/metricsRange'

/** Cada cuánto se refresca un período que incluye hoy (solo con la pestaña visible). */
export const METRICS_REFRESH_MS = 60_000

/**
 * Una sola consulta con todas las secciones del período. El rango se calcula al consultar (no al
 * renderizar), así que cada refresco pide "hasta ahora"; la clave solo lleva el período, no el
 * instante. Al cambiar de período se conserva lo anterior mientras llega lo nuevo.
 */
export function useMetricsOverview(input: MetricsRangeInput) {
  const resolution = resolveMetricsRange(input)
  const valid = resolution.ok
  const includesToday = resolution.ok && resolution.includesToday

  return useQuery({
    queryKey: ['metrics-overview', input.preset, input.from, input.to, chileDayKey(new Date())],
    queryFn: () => {
      const fresh = resolveMetricsRange(input)
      if (!fresh.ok) throw new Error(fresh.error)
      return DashboardAPI.getMetricsOverview(fresh.from, fresh.to)
    },
    enabled: valid,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    // react-query pausa el intervalo con la pestaña oculta (refetchIntervalInBackground es false por defecto).
    refetchInterval: includesToday ? METRICS_REFRESH_MS : false,
    refetchOnWindowFocus: false,
  })
}
