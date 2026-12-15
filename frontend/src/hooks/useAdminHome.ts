import { getAdminHome } from '@/api/HomeAPI'
import { useAuth } from '@/hooks/useAuth'
import { homeKeys, useHomeSummary, type HomeSummary } from '@/hooks/useHomeSummary'
import type { AdminHome } from '@/types/home'

/** Inicio de Administración: `GET /home/admin`, cada 30 s y al llegar avisos o alertas del Guardián. */
export function useAdminHome(): HomeSummary<AdminHome> {
  const { data: user } = useAuth()
  return useHomeSummary({
    queryKey: homeKeys.admin(user?.id),
    queryFn: getAdminHome,
    realtime: ['notification', 'anomaly'],
  })
}
