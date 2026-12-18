import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getEntranceCameras, updateEntranceCameras, type EntranceCamerasOverview } from '@/api/EntranceCamerasAPI'

export const ENTRANCE_CAMERAS_QUERY_KEY = ['entrance-cameras'] as const

export function useEntranceCameras(enabled = true) {
  return useQuery({ queryKey: ENTRANCE_CAMERAS_QUERY_KEY, queryFn: getEntranceCameras, retry: false, enabled })
}

/** Guarda la lista de un kiosco; el kiosco que devuelve el servidor reemplaza al de la caché. */
export function useUpdateEntranceCameras() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ kioskId, cameraIds }: { kioskId: string; cameraIds: string[] }) => updateEntranceCameras(kioskId, cameraIds),
    onSuccess: (kiosk) => {
      queryClient.setQueryData<EntranceCamerasOverview>(ENTRANCE_CAMERAS_QUERY_KEY, (current) =>
        current ? { ...current, kiosks: current.kiosks.map((item) => (item.id === kiosk.id ? kiosk : item)) } : current,
      )
    },
  })
}
