import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'react-toastify'
import { cancelVisit, deleteVisit } from '@/api/VisitAPI'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import type { Visit } from '@/types/index'

export interface VisitConfirmAction {
  kind: 'cancel' | 'delete'
  visit: Visit
}

interface VisitConfirmDialogProps {
  /** Acción a confirmar; `null` cierra el diálogo. */
  action: VisitConfirmAction | null
  onClose: () => void
  /**
   * Se llama cuando la acción tuvo éxito, ANTES de refrescar la lista: así
   * quien la abrió puede soltar la visita (p. ej. el `?visit=` de una
   * eliminada) sin que el refetch la dé por inexistente.
   */
  onDone?: (action: VisitConfirmAction) => void
}

const COPY = {
  cancel: {
    title: (name: string) => `¿Cancelar la visita de ${name}?`,
    description: 'Su código dejará de funcionar. Puedes invitarla de nuevo cuando quieras.',
    confirm: 'Cancelar visita',
    pending: 'Cancelando…',
    success: 'Visita cancelada',
    failure: 'No pudimos cancelar la visita. Inténtalo de nuevo.',
  },
  delete: {
    title: (name: string) => `¿Eliminar la visita de ${name}?`,
    description: 'Se quita del historial de visitas y no se puede recuperar desde la app.',
    confirm: 'Eliminar',
    pending: 'Eliminando…',
    success: 'Visita eliminada',
    failure: 'No pudimos eliminar la visita. Inténtalo de nuevo.',
  },
} as const

/**
 * Único diálogo de confirmación para cancelar o eliminar una visita: dice qué
 * pasa después y ejecuta la acción. Refresca la lista también si falla (un 409
 * significa que la visita cambió de estado).
 */
export function VisitConfirmDialog({ action, onClose, onDone }: VisitConfirmDialogProps) {
  const queryClient = useQueryClient()
  // La última acción se conserva mientras el diálogo se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(action)
  if (action && action !== shown) {
    setShown(action)
  }

  const mutation = useMutation({
    mutationFn: async ({ kind, visit }: VisitConfirmAction) => {
      if (kind === 'cancel') {
        await cancelVisit(visit.id)
      } else {
        await deleteVisit(visit.id)
      }
    },
    onSuccess: (_data, variables) => {
      toast.success(COPY[variables.kind].success)
      onDone?.(variables)
    },
    onError: (error: Error, { kind }) => {
      toast.error(error.message || COPY[kind].failure)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['visits'] }),
  })

  const copy = COPY[shown?.kind ?? 'cancel']

  const handleConfirm = () => {
    if (!action) return
    mutation.mutate(action, { onSettled: onClose })
  }

  const handleClose = () => {
    if (!mutation.isPending) onClose()
  }

  return (
    <Dialog open={action !== null} onClose={handleClose} size="sm">
      <DialogTitle>{copy.title(shown?.visit.visitorName ?? '')}</DialogTitle>
      <DialogDescription>{copy.description}</DialogDescription>
      <DialogActions>
        <Button plain onClick={handleClose} disabled={mutation.isPending}>
          Volver
        </Button>
        <Button color="red" onClick={handleConfirm} disabled={mutation.isPending}>
          {mutation.isPending ? copy.pending : copy.confirm}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
