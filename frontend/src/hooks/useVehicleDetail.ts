import { useQuery } from '@tanstack/react-query'
import { getVehicle } from '@/api/VehicleAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { vehicleDetailKey } from '@/hooks/useVehicleList'
import type { VehicleDetail, VehicleView } from '@/types/index'

interface VehicleDetailResult {
  vehicle: VehicleDetail | undefined
  isLoading: boolean
  /** 404 (no existe o no es de la casa), 403 o un id que no es UUID (400): reintentar no lo arregla. */
  isMissing: boolean
  /** Falla de red u otro error que sí puede arreglarse reintentando. */
  error: unknown
  refetch: () => void
}

/**
 * Un vehículo por id. Mientras llega el detalle completo se usa la fila de la lista (`placeholder`),
 * así el panel abre al instante; el detalle suma lo que la lista no trae (la visita vigente).
 */
export function useVehicleDetail(
  id: string | null,
  placeholder: VehicleView | undefined,
  /** Id que se acaba de eliminar: no se vuelve a pedir (daría "no encontrado"). */
  skip = false,
): VehicleDetailResult {
  const query = useQuery({
    queryKey: vehicleDetailKey(id ?? ''),
    queryFn: () => getVehicle(id ?? ''),
    enabled: id !== null && !skip,
    placeholderData: placeholder,
    retry: (failureCount, error) => {
      const status = getApiErrorStatus(error)
      return failureCount < 1 && status !== 400 && status !== 403 && status !== 404
    },
  })

  const status = getApiErrorStatus(query.error)
  const isMissing = status === 400 || status === 403 || status === 404

  return {
    vehicle: id !== null && !skip && !isMissing ? query.data : undefined,
    isLoading: id !== null && !skip && query.isLoading,
    isMissing: id !== null && !skip && isMissing,
    error: isMissing ? null : query.error,
    refetch: () => void query.refetch(),
  }
}
