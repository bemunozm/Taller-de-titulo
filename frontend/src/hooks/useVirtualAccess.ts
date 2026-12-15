import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  disableVirtualAccess,
  enableVirtualAccess,
  getVirtualAccess,
  rotateVirtualAccess,
  type VirtualAccessStatus,
} from '@/api/VirtualAccessAPI'

export const VIRTUAL_ACCESS_QUERY_KEY = ['virtual-access'] as const

export type VirtualAccessAction = 'enable' | 'rotate' | 'disable'

const ACTIONS: Record<VirtualAccessAction, () => Promise<VirtualAccessStatus>> = {
  enable: enableVirtualAccess,
  rotate: rotateVirtualAccess,
  disable: disableVirtualAccess,
}

export function useVirtualAccessStatus() {
  return useQuery({ queryKey: VIRTUAL_ACCESS_QUERY_KEY, queryFn: getVirtualAccess, retry: false })
}

/** Activar, generar un afiche nuevo o desactivar: el estado que devuelve el servidor reemplaza al de la caché. */
export function useVirtualAccessAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (action: VirtualAccessAction) => ACTIONS[action](),
    onSuccess: (status) => {
      queryClient.setQueryData(VIRTUAL_ACCESS_QUERY_KEY, status)
    },
  })
}
