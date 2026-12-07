import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import { GATE_OCCUPIED_TITLE } from '@/components/GateSafetyNotice'

interface GateSafetyConfirmDialogProps {
  open: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** Confirmación explícita antes de abrir el portón a mano con una persona en la puerta peatonal. */
export function GateSafetyConfirmDialog({ open, onConfirm, onCancel }: GateSafetyConfirmDialogProps) {
  return (
    <Dialog open={open} onClose={onCancel} size="sm">
      <DialogTitle>{GATE_OCCUPIED_TITLE}</DialogTitle>
      <DialogDescription>El portón se mueve hacia esa puerta. ¿Abrir de todos modos?</DialogDescription>
      <DialogActions>
        <Button plain onClick={onCancel}>
          Cancelar
        </Button>
        <Button color="red" onClick={onConfirm}>
          Abrir de todos modos
        </Button>
      </DialogActions>
    </Dialog>
  )
}
