import { useCallback, useEffect, useState } from 'react'

export interface SheetGuardState {
  /** Hay cambios sin guardar. */
  dirty: boolean
  /** Hay una acción en curso (guardar, restablecer): no se puede cerrar. */
  busy: boolean
}

const IDLE: SheetGuardState = { dirty: false, busy: false }

/**
 * Guardia de cierre de una hoja con cambios sin guardar. La hoja de adentro informa su estado con
 * `setGuard`; la de afuera la pasa a `BottomSheet` (`onCloseAttempt` y `dismissible`).
 * Cualquier intento de cerrar (X, Escape, fondo, gesto, "Cancelar") pregunta; con la pregunta abierta,
 * Escape la cierra ("Seguir editando").
 */
export function useSheetExit(open: boolean, onClose: () => void) {
  const [guard, setGuardState] = useState<SheetGuardState>(IDLE)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (!open) {
      setConfirming(false)
      setGuardState(IDLE)
    }
  }, [open])

  const setGuard = useCallback((next: SheetGuardState) => {
    setGuardState((previous) => (previous.dirty === next.dirty && previous.busy === next.busy ? previous : next))
  }, [])

  const attemptClose = useCallback(() => {
    if (guard.dirty) setConfirming((previous) => !previous)
    else onClose()
  }, [guard.dirty, onClose])

  const keepEditing = useCallback(() => setConfirming(false), [])

  const leave = useCallback(() => {
    setConfirming(false)
    onClose()
  }, [onClose])

  return { guard, setGuard, confirming, attemptClose, keepEditing, leave }
}

export type SheetExit = ReturnType<typeof useSheetExit>
