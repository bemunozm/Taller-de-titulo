import { useEffect } from 'react'
import { ConfirmOverlay } from '@/components/camera-settings/sheets/SheetLayout'
import type { SheetExit } from '@/components/camera-settings/sheets/useSheetExit'

/**
 * Informa a la guardia de cierre de la hoja si hay cambios sin guardar. Cualquier intento de cerrar (Esc, clic
 * afuera, X, gesto o "Cancelar") pregunta antes mientras `dirty` sea verdadero.
 */
export function useReportDirty(exit: SheetExit, dirty: boolean): void {
  const { setGuard } = exit
  useEffect(() => setGuard({ dirty, busy: false }), [dirty, setGuard])
}

interface UnsavedChangesOverlayProps {
  exit: SheetExit
  /** Qué se pierde al salir: depende de si se crea o se edita. */
  description: string
}

/** La pregunta "¿Salir sin guardar?", sobre la hoja misma. El contenedor debe ser `relative`. */
export function UnsavedChangesOverlay({ exit, description }: UnsavedChangesOverlayProps) {
  if (!exit.confirming) return null
  return (
    <ConfirmOverlay
      title="¿Salir sin guardar?"
      description={description}
      confirmLabel="Salir sin guardar"
      cancelLabel="Seguir editando"
      onConfirm={exit.leave}
      onCancel={exit.keepEditing}
    />
  )
}
