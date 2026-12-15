import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogDescription, DialogTitle } from '@/components/ui/Dialog'

export type VirtualAccessConfirmKind = 'rotate' | 'disable'

const COPY = {
  rotate: {
    title: '¿Generar un afiche nuevo?',
    description:
      'El afiche impreso que está pegado hoy dejará de servir de inmediato, y quienes lo estén usando tendrán que escanear el nuevo. Después tendrás que imprimir el afiche nuevo y reemplazarlo en la entrada.',
    confirm: 'Generar afiche nuevo',
    pending: 'Generando…',
  },
  disable: {
    title: '¿Desactivar el acceso por QR?',
    description:
      'El afiche pegado en la entrada dejará de funcionar de inmediato: las visitas ya no podrán abrir la puerta con su código desde el celular. Para volver a usarlo tendrás que activarlo de nuevo e imprimir un afiche nuevo.',
    confirm: 'Desactivar',
    pending: 'Desactivando…',
  },
} as const

interface VirtualAccessConfirmDialogProps {
  /** Acción a confirmar; `null` cierra el diálogo. */
  kind: VirtualAccessConfirmKind | null
  isPending: boolean
  onConfirm: (kind: VirtualAccessConfirmKind) => void
  onClose: () => void
}

/** Confirmación de las dos acciones que cortan el afiche impreso: dice qué deja de funcionar y qué sigue. */
export function VirtualAccessConfirmDialog({ kind, isPending, onConfirm, onClose }: VirtualAccessConfirmDialogProps) {
  // El texto se conserva mientras el diálogo se cierra, para que no desaparezca antes que el panel.
  const [shown, setShown] = useState<VirtualAccessConfirmKind>('rotate')
  if (kind && kind !== shown) setShown(kind)
  const copy = COPY[shown]

  const handleClose = () => {
    if (!isPending) onClose()
  }

  return (
    <Dialog open={kind !== null} onClose={handleClose} size="md">
      <DialogTitle>{copy.title}</DialogTitle>
      <DialogDescription>{copy.description}</DialogDescription>
      <DialogActions>
        <Button plain onClick={handleClose} disabled={isPending}>
          Volver
        </Button>
        <Button color="red" onClick={() => kind && onConfirm(kind)} disabled={isPending}>
          {isPending ? copy.pending : copy.confirm}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
