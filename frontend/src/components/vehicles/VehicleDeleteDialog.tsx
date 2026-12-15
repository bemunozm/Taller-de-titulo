import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'react-toastify'
import { deleteVehicle } from '@/api/VehicleAPI'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { INACTIVE_VEHICLE_DELETE_FORBIDDEN_MESSAGE } from '@/helpers/vehicleAccess'
import { getRowExitDelay } from '@/helpers/vehicleMotion'
import { formatChileanPlate } from '@/helpers/visitsView'
import { useSetVehicleActive } from '@/hooks/useSetVehicleActive'
import { VEHICLES_KEY } from '@/hooks/useVehicleList'
import type { VehicleView } from '@/types/index'

interface VehicleDeleteDialogProps {
  /** Vehículo a eliminar; `null` cierra el diálogo. */
  vehicle: VehicleView | null
  onClose: () => void
  /**
   * Se llama cuando se eliminó, ANTES de refrescar la lista: así quien lo abrió puede soltar
   * `?vehicle=` sin que el refetch lo dé por inexistente.
   */
  onDeleted: (vehicle: VehicleView) => void
  canUpdate: boolean
  canViewAll: boolean
}

/**
 * Eliminar es la única acción que pide una ventana, porque no tiene vuelta atrás. Si el vehículo
 * tiene visitas asociadas el servidor responde 409: el diálogo lo explica y ofrece desactivarlo.
 */
export function VehicleDeleteDialog({ vehicle, onClose, onDeleted, canUpdate, canViewAll }: VehicleDeleteDialogProps) {
  const queryClient = useQueryClient()
  // El último vehículo se conserva mientras el diálogo se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(vehicle)
  const [blocked, setBlocked] = useState(false)
  const [previous, setPrevious] = useState(vehicle)
  if (vehicle !== previous) {
    // Cada apertura parte del diálogo normal, aunque la anterior haya terminado en "No se puede eliminar".
    setPrevious(vehicle)
    if (vehicle) {
      setShown(vehicle)
      setBlocked(false)
    }
  }

  const setActive = useSetVehicleActive()

  const mutation = useMutation({
    mutationFn: (target: VehicleView) => deleteVehicle(target.id),
    onSuccess: (_data, target) => {
      toast.success('Vehículo eliminado')
      onDeleted(target)
      onClose()
    },
    onError: (error: Error, target) => {
      const status = getApiErrorStatus(error)
      if (status === 409) {
        setBlocked(true)
        return
      }
      if (status === 403) {
        toast.error(
          target.active === false && !canViewAll
            ? INACTIVE_VEHICLE_DELETE_FORBIDDEN_MESSAGE
            : error.message || 'No puedes eliminar este vehículo',
        )
        onClose()
        return
      }
      toast.error(error.message || 'No pudimos eliminar el vehículo. Inténtalo de nuevo.')
    },
    // También tras un error: un 403 puede venir de una fila vieja (p. ej. ya inactivo). Al eliminar con éxito se
    // espera a que la fila termine de desvanecerse (`onDeleted` ya la marcó) antes de sacarla de la lista.
    onSettled: (_data, error) => {
      const delay = error ? 0 : getRowExitDelay()
      const refresh = () => void queryClient.invalidateQueries({ queryKey: VEHICLES_KEY })
      if (delay === 0) refresh()
      else window.setTimeout(refresh, delay)
    },
  })

  const busy = mutation.isPending || setActive.isPending
  const handleClose = () => {
    if (!busy) onClose()
  }

  const canDeactivate = canUpdate && shown?.active !== false
  const plate = shown ? formatChileanPlate(shown.plate) : ''

  const handleDeactivate = () => {
    if (!shown) return
    setActive.mutate({ vehicle: shown, active: false }, { onSuccess: onClose })
  }

  return (
    <Dialog open={vehicle !== null} onClose={handleClose} size="sm">
      {blocked ? (
        <>
          <DialogTitle>No se puede eliminar</DialogTitle>
          <DialogDescription>
            Este vehículo tiene visitas asociadas.
            {canDeactivate
              ? ' Puedes desactivarlo: el portón dejará de reconocerlo y el historial se conserva.'
              : ' El portón ya no lo reconoce y el historial se conserva.'}
          </DialogDescription>
          <DialogActions>
            <Button plain onClick={handleClose} disabled={busy}>
              {canDeactivate ? 'Cancelar' : 'Entendido'}
            </Button>
            {canDeactivate ? (
              <Button color="brand" onClick={handleDeactivate} disabled={busy}>
                {setActive.isPending ? 'Desactivando…' : 'Desactivar'}
              </Button>
            ) : null}
          </DialogActions>
        </>
      ) : (
        <>
          <DialogTitle>{`¿Eliminar ${plate}?`}</DialogTitle>
          <DialogDescription>
            El portón dejará de reconocerla. Sus pasos anteriores siguen en Trazabilidad. No se puede deshacer.
          </DialogDescription>
          <DialogActions>
            <Button plain onClick={handleClose} disabled={busy}>
              Cancelar
            </Button>
            <Button color="red" onClick={() => shown && mutation.mutate(shown)} disabled={busy}>
              {mutation.isPending ? 'Eliminando…' : 'Eliminar'}
            </Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  )
}
