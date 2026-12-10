import { getResidentHome } from '@/api/HomeAPI'
import { useAuth } from '@/hooks/useAuth'
import { homeKeys, useHomeSummary, type HomeSummary } from '@/hooks/useHomeSummary'
import type { ResidentHome } from '@/types/home'

/** Inicio del residente: `GET /home/resident`, cada 30 s y al llegar un aviso. */
export function useResidentHome(): HomeSummary<ResidentHome> {
  const { data: user } = useAuth()
  return useHomeSummary({
    queryKey: homeKeys.resident(user?.id),
    queryFn: getResidentHome,
    realtime: ['notification'],
  })
}
