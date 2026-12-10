import { CameraIcon, ExclamationTriangleIcon, VideoCameraSlashIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { CameraCaptureController, CameraCaptureStatus } from '@/hooks/useCameraCapture'

interface CameraCaptureProps {
  camera: CameraCaptureController
  title?: string
}

const FAILURE_COPY: Partial<Record<CameraCaptureStatus, { title: string; detail: string }>> = {
  denied: {
    title: 'No tenemos permiso para usar la cámara',
    detail: 'Actívalo en la configuración de tu navegador y vuelve a intentarlo, o elige una foto de tu galería.',
  },
  unavailable: {
    title: 'No encontramos una cámara',
    detail: 'Este equipo no tiene una cámara disponible. Puedes elegir una foto de tu galería.',
  },
  error: {
    title: 'No pudimos encender la cámara',
    detail: 'Puede que otra aplicación la esté usando. Ciérrala e inténtalo de nuevo, o elige una foto de tu galería.',
  },
}

/**
 * Diálogo para sacar una foto con la cámara. Es solo la vista: el estado, el permiso y la limpieza del
 * stream viven en `useCameraCapture`, que se crea en quien lo usa para poder abrirlo desde un botón.
 */
export function CameraCapture({ camera, title = 'Tomar una foto' }: CameraCaptureProps) {
  const { status, isOpen, videoRef, close, open, capture } = camera
  const failure = FAILURE_COPY[status]
  const showVideo = status === 'live' || status === 'starting'

  return (
    <BottomSheet open={isOpen} onClose={close} size="md" desktopSurface="surface" spacious>
      <BottomSheetHeader title={title} />
      <BottomSheetBody className="flex flex-col gap-4 pt-1">
        {showVideo ? (
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-video">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              aria-label="Vista previa de la cámara"
              className={clsx('size-full object-cover', status !== 'live' && 'invisible')}
            />
            {status === 'starting' ? (
              <p role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm font-medium text-white">
                <CameraIcon aria-hidden="true" className="size-5 motion-safe:animate-pulse" />
                Activando la cámara…
              </p>
            ) : null}
          </div>
        ) : null}

        {failure ? (
          <div role="alert" className="flex items-start gap-3 rounded-2xl bg-warning/10 p-4">
            <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-warning/18 text-warning">
              {status === 'unavailable' ? <VideoCameraSlashIcon className="size-[18px]" /> : <ExclamationTriangleIcon className="size-[18px]" />}
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-[15px] font-semibold text-fg">{failure.title}</p>
              <p className="text-sm leading-snug text-fg-muted">{failure.detail}</p>
            </div>
          </div>
        ) : null}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={close}>
            {failure ? 'Entendido' : 'Cancelar'}
          </button>
          {status === 'denied' || status === 'error' ? (
            <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={open}>
              Reintentar
            </button>
          ) : null}
          {showVideo ? (
            <Button type="button" color="brand" disabled={status !== 'live'} onClick={capture} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
              Capturar
            </Button>
          ) : null}
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
