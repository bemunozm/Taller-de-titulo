import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listCameras } from '@/api/CameraAPI'

export interface FaceReviewCameraOption {
  id: string
  name: string
}

/**
 * Cámaras para filtrar la cola. Comparte la caché `['cameras']` con Trazabilidad: si ya se cargaron no hay otra petición.
 * Con `enabled: false` (super administrador: la lista mezclaría condominios) no consulta.
 */
export function useFaceReviewCameras(enabled: boolean): FaceReviewCameraOption[] {
  const query = useQuery({ queryKey: ['cameras'], queryFn: listCameras, retry: false, staleTime: 5 * 60_000, enabled })
  return useMemo(
    () => (query.data ?? []).map((camera) => ({ id: camera.id, name: camera.name || camera.location || 'Cámara sin nombre' })),
    [query.data],
  )
}
