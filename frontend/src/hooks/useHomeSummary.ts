import { useEffect } from 'react'
import { useQuery, useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query'
import { useAuth } from '@/hooks/useAuth'
import { webSocketService } from '@/services/WebSocketService'

/** Cada cuánto se refresca Inicio (react-query lo pausa con la pestaña oculta). */
export const HOME_REFRESH_MS = 30_000

/** Una ráfaga de eventos del socket pide el resumen una sola vez, pasado este tiempo. */
export const HOME_INVALIDATE_MS = 2_500

export const homeKeys = {
  all: ['home'] as const,
  admin: (userId: string | undefined) => ['home', 'admin', userId] as const,
  resident: (userId: string | undefined) => ['home', 'resident', userId] as const,
}

interface UseHomeSummaryOptions<T> {
  queryKey: QueryKey
  queryFn: () => Promise<T>
  /** Eventos del socket que hacen pedir el resumen de nuevo. */
  realtime: ReadonlyArray<'notification' | 'anomaly'>
}

export interface HomeSummary<T> {
  data: T | undefined
  /** Aún no llega nada (ni guardado). */
  isLoading: boolean
  /** La solicitud falló y no hay nada guardado que mostrar. */
  isFailed: boolean
  /** Lo que se ve son datos guardados: la última solicitud falló o el equipo no tiene red. */
  isStale: boolean
  /** Cuándo llegaron los datos que se ven (ms desde 1970); 0 si aún no llegan. */
  updatedAt: number
  refetch: () => void
}

/**
 * Resumen de Inicio: se refresca cada 30 s y al llegar un evento del socket de la sesión
 * (`notification`, `security:anomaly_*`). No abre otra conexión: se suscribe a la de
 * `RealtimeConnection` a través de `webSocketService`.
 */
export function useHomeSummary<T>({ queryKey, queryFn, realtime }: UseHomeSummaryOptions<T>): HomeSummary<T> {
  const { data: user } = useAuth()
  const queryClient = useQueryClient()
  const enabled = !!user?.id

  const query: UseQueryResult<T> = useQuery({
    queryKey,
    queryFn,
    enabled,
    staleTime: 10_000,
    refetchInterval: HOME_REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: 1,
  })

  const wantsNotification = realtime.includes('notification')
  const wantsAnomaly = realtime.includes('anomaly')

  useEffect(() => {
    if (!enabled) return
    // Throttle: el primer evento arma el temporizador y los siguientes lo reutilizan, así 20 avisos
    // seguidos son una sola petición.
    let timer: ReturnType<typeof setTimeout> | null = null
    const refresh = () => {
      if (timer !== null) return
      timer = setTimeout(() => {
        timer = null
        void queryClient.invalidateQueries({ queryKey: homeKeys.all })
      }, HOME_INVALIDATE_MS)
    }
    const unsubscribers: Array<() => void> = []
    if (wantsNotification) unsubscribers.push(webSocketService.onNotification(refresh))
    if (wantsAnomaly) {
      unsubscribers.push(webSocketService.onAnomalyHighlight(refresh))
      unsubscribers.push(webSocketService.onAnomalyUpdated(refresh))
    }
    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe())
      if (timer !== null) clearTimeout(timer)
    }
  }, [enabled, queryClient, wantsNotification, wantsAnomaly])

  const hasData = query.data !== undefined
  return {
    data: query.data,
    isLoading: enabled ? query.isPending && !query.isError : true,
    isFailed: query.isError && !hasData,
    isStale: hasData && (query.isError || query.fetchStatus === 'paused'),
    updatedAt: query.dataUpdatedAt,
    refetch: () => {
      void query.refetch()
    },
  }
}
