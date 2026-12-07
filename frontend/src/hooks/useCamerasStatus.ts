import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { getCamerasStatus, type CamerasStatusResponse } from '@/api/CameraAPI'

export const CAMERAS_KEY = ['cameras'] as const
/** Cuelga de `['cameras']`: cada cambio de una cámara (que invalida la lista) refresca también el estado. */
export const CAMERAS_STATUS_KEY = ['cameras', 'status'] as const

export const STATUS_REFRESH_MS = 30_000

/**
 * Estado de cada cámara y del sistema. Se refresca solo cada 30 s; TanStack Query lo pausa mientras
 * la pestaña está oculta. Sin permiso no se consulta.
 */
export function useCamerasStatus(enabled: boolean): UseQueryResult<CamerasStatusResponse> {
  return useQuery({
    queryKey: CAMERAS_STATUS_KEY,
    queryFn: getCamerasStatus,
    enabled,
    refetchInterval: STATUS_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: false,
  })
}
