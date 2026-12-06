import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { updateVehicle } from '@/api/VehicleAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { isVehicleEscalation, VEHICLE_ESCALATION_FORBIDDEN_MESSAGE } from '@/helpers/vehicleAccess'
import { VEHICLES_KEY } from '@/hooks/useVehicleList'
import type { Vehicle } from '@/types/index'

interface SetActiveVariables {
  vehicle: Pick<Vehicle, 'id' | 'active' | 'accessLevel'>
  active: boolean
}

/**
 * Activar o desactivar un vehículo sin abrir el formulario. El servidor es la autoridad: un 403
 * (p. ej. un residente que reactiva) se explica con su mensaje y la lista se refresca.
 */
export function useSetVehicleActive() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ vehicle, active }: SetActiveVariables) => updateVehicle({ id: vehicle.id, formData: { active } }),
    onSuccess: (_vehicle, { active }) => {
      toast.success(active ? 'Vehículo activado' : 'Vehículo desactivado')
    },
    onError: (error: Error, { vehicle, active }) => {
      if (getApiErrorStatus(error) === 403 && isVehicleEscalation(vehicle, { active })) {
        toast.error(VEHICLE_ESCALATION_FORBIDDEN_MESSAGE)
        return
      }
      toast.error(error.message || 'No pudimos cambiar el estado del vehículo')
    },
    // También tras un error: un 403 o 404 significa que la fila quedó vieja.
    onSettled: () => queryClient.invalidateQueries({ queryKey: VEHICLES_KEY }),
  })
}
