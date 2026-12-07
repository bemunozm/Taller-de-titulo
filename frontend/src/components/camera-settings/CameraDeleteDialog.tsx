import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'react-toastify'
import { deleteCamera, updateCamera } from '@/api/CameraAPI'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { CAMERAS_KEY } from '@/hooks/useCamerasStatus'
import type { Camera } from '@/types/index'
import clsx from 'clsx'

interface CameraDeleteDialogProps {
  /** Cámara a eliminar; `null` cierra. */
  camera: Camera | null
  onClose: () => void
  /** Se llamó al eliminar, antes de refrescar la lista: quien lo abrió suelta `?camera=`. */
  onDeleted: (camera: Camera) => void
  /** Puede ofrecer "Mejor desactivarla" (`cameras.update`). */
  canUpdate: boolean
}

const DELETE_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-xl bg-danger px-4 text-sm font-semibold whitespace-nowrap text-surface transition-[opacity,scale] duration-150 ease-(--ease-out) active:scale-[0.97] pointer-fine:hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

/**
 * Eliminar no tiene vuelta atrás: el diálogo dice lo que se pierde y ofrece desactivarla, que conserva todo.
 * Si el servidor no puede borrar las fotos responde 503 y la cámara sigue ahí: se dice dentro del diálogo.
 */
export function CameraDeleteDialog({ camera, onClose, onDeleted, canUpdate }: CameraDeleteDialogProps) {
  const queryClient = useQueryClient()
  // La última cámara se conserva mientras la hoja se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(camera)
  const [previous, setPrevious] = useState(camera)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  if (camera !== previous) {
    setPrevious(camera)
    if (camera) {
      setShown(camera)
      setErrorMessage(null)
    }
  }

  const refresh = () => queryClient.invalidateQueries({ queryKey: CAMERAS_KEY })

  const remove = useMutation({
    mutationFn: (target: Camera) => deleteCamera(target.id),
    onSuccess: (_data, target) => {
      toast.success('Cámara eliminada.')
      onDeleted(target)
      onClose()
    },
    onError: (error: Error) => setErrorMessage(error.message || 'No pudimos eliminar la cámara. Inténtalo de nuevo.'),
    onSettled: refresh,
  })

  const deactivate = useMutation({
    mutationFn: (target: Camera) => updateCamera(target.id, { active: false }),
    onSuccess: () => {
      toast.success('Cámara desactivada.')
      onClose()
    },
    onError: (error: Error) => setErrorMessage(error.message || 'No pudimos desactivar la cámara. Inténtalo de nuevo.'),
    onSettled: refresh,
  })

  const busy = remove.isPending || deactivate.isPending
  const canDeactivate = canUpdate && shown?.active !== false
  const handleClose = () => {
    if (!busy) onClose()
  }

  return (
    <BottomSheet open={camera !== null} onClose={handleClose} dismissible={!busy} size="sm" desktopSurface="surface" spacious>
      <BottomSheetHeader title={`¿Eliminar "${shown?.name ?? ''}"?`} showClose={false} />
      <BottomSheetBody className="flex flex-col gap-3">
        <p className="text-sm leading-relaxed text-fg-muted">
          Se borran también el registro de personas de esta cámara y sus fotos. Los pasos de vehículos se conservan. No se puede deshacer.
        </p>
        {canDeactivate ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => shown && deactivate.mutate(shown)}
            className="self-start rounded-md text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
          >
            {deactivate.isPending ? 'Desactivando…' : 'Mejor desactivarla'}
          </button>
        ) : null}
        {errorMessage ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
            {errorMessage}
          </p>
        ) : null}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} disabled={busy} onClick={handleClose}>
            Cancelar
          </button>
          <button
            type="button"
            className={clsx(DELETE_BUTTON, 'flex-1 lg:flex-none')}
            disabled={busy}
            onClick={() => {
              setErrorMessage(null)
              if (shown) remove.mutate(shown)
            }}
          >
            {remove.isPending ? 'Eliminando…' : 'Eliminar'}
          </button>
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}

