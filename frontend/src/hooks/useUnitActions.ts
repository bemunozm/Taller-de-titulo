import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { deleteUnit, restoreUnit, updateUnit } from '@/api/UnitAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { invalidateHousehold } from '@/hooks/householdKeys'
import type { Unit } from '@/types/index'

interface UseUnitActionsOptions {
  /**
   * El servidor se negó a desactivar o eliminar porque vive una familia (409): quien llama muestra el aviso
   * "Primero libera la unidad" con el mensaje del servidor.
   */
  onBlocked: (message: string) => void
  onDeleted?: (unit: Pick<Unit, 'id'>) => void
}

/** Desactivar, activar, eliminar y restaurar una unidad; todas refrescan listas, conteos y portada. */
export function useUnitActions({ onBlocked, onDeleted }: UseUnitActionsOptions) {
  const queryClient = useQueryClient()
  const refresh = () => invalidateHousehold(queryClient)

  const setActive = useMutation({
    mutationFn: ({ unit, active }: { unit: Pick<Unit, 'id'>; active: boolean }) =>
      updateUnit({ id: unit.id, formData: { active } }),
    onSuccess: (_unit, { active }) => toast.success(active ? 'Unidad activada.' : 'Unidad desactivada.'),
    onError: (error, { active }) => {
      if (!active && getApiErrorStatus(error) === 409) onBlocked(error.message)
      else toast.error(error.message)
    },
    onSettled: refresh,
  })

  const remove = useMutation({
    mutationFn: (unit: Pick<Unit, 'id'>) => deleteUnit(unit.id),
    onSuccess: (_data, unit) => {
      toast.success('Unidad eliminada. Se puede restaurar desde "Eliminadas".')
      onDeleted?.(unit)
    },
    onError: (error) => {
      if (getApiErrorStatus(error) === 409) onBlocked(error.message)
      else toast.error(error.message)
    },
    onSettled: refresh,
  })

  const restore = useMutation({
    mutationFn: (unit: Pick<Unit, 'id'>) => restoreUnit(unit.id),
    onSuccess: () => toast.success('Unidad restaurada. Vuelve sin familia.'),
    onError: (error) => toast.error(error.message),
    onSettled: refresh,
  })

  return { setActive, remove, restore, busy: setActive.isPending || remove.isPending || restore.isPending }
}
