import { ArrowsPointingOutIcon, ExclamationCircleIcon, PhotoIcon, VideoCameraIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { ImageLightbox } from '@/components/media/ImageLightbox'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'
import { isPhotoRetentionOver } from '@/helpers/technicalData'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'

const STAGE_BASE = 'relative aspect-[5/3] w-full overflow-hidden bg-video text-white'

interface EvidenceStageProps {
  /** Foto principal (cuadro completo, foto de la alerta o de la persona); `null` si el registro no tiene. */
  path: string | null
  /** Recorte de la patente: va como inserto sobre la foto principal. */
  cropPath?: string | null
  /** Nombre de la cámara que tomó la foto. */
  cameraName: string | null
  /** Texto alternativo real de la foto. */
  alt: string
  /** Momento del registro: decide si una foto que falta "nunca hubo" o "se borró". */
  recordedAt: string
  /** Nombre base del archivo al descargar. */
  downloadName: string
  /** Texto del recorte, p. ej. la patente leída. */
  cropLabel?: string
  className?: string
}

function Overlay({ children, role }: { children: ReactNode; role?: 'alert' | 'status' }) {
  return (
    <div
      role={role}
      className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-white/80"
    >
      {children}
    </div>
  )
}

function CameraChip({ name }: { name: string }) {
  return (
    <span className="absolute top-3 left-3 inline-flex max-w-[70%] items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-sm">
      <VideoCameraIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  )
}

function CropInset({ path, label }: { path: string; label?: string }) {
  const crop = useAuthenticatedImage(path)
  if (crop.status !== 'ready' || crop.src === null) return null
  return (
    <figure className="absolute bottom-3 left-3 flex flex-col gap-1 rounded-lg bg-black/55 p-1.5 backdrop-blur-sm">
      <figcaption className="px-1 text-[10px] font-semibold tracking-[0.08em] text-white/80">RECORTE</figcaption>
      <img src={crop.src} alt={label ? `Recorte de la patente ${label}` : 'Recorte de la patente'} className="h-9 w-auto max-w-[150px] rounded-md bg-white object-contain" />
    </figure>
  )
}

/**
 * Foto de evidencia de un registro, con sus seis estados: cargando (silueta),
 * disponible (chip de cámara, recorte y ampliar), nunca hubo foto, borrada por
 * la política de retención, error (reintenta solo la imagen) y ampliada.
 */
export function EvidenceStage({
  path,
  cropPath = null,
  cameraName,
  alt,
  recordedAt,
  downloadName,
  cropLabel,
  className,
}: EvidenceStageProps) {
  const image = useAuthenticatedImage(path)
  const [enlarged, setEnlarged] = useState(false)
  const stage = clsx(STAGE_BASE, className)

  if (path === null) {
    const deleted = isPhotoRetentionOver(recordedAt)
    return (
      <div className={stage} data-state={deleted ? 'deleted' : 'never'}>
        <Overlay role="status">
          <PhotoIcon aria-hidden="true" className="size-7" />
          {deleted ? (
            <p>
              La foto se borró a los {RETENTION_DAYS.images} días.
              <br />
              El registro se conserva hasta los {RETENTION_DAYS.accessLogs}.
            </p>
          ) : (
            <p>
              Este registro no tiene foto.
              <br />
              La cámara no alcanzó a guardar la imagen.
            </p>
          )}
        </Overlay>
      </div>
    )
  }

  if (image.status === 'not-found') {
    return (
      <div className={stage} data-state="deleted">
        <Overlay role="status">
          <PhotoIcon aria-hidden="true" className="size-7" />
          <p>
            La foto ya no está disponible.
            <br />
            Se borra a los {RETENTION_DAYS.images} días.
          </p>
        </Overlay>
      </div>
    )
  }

  if (image.status === 'error') {
    return (
      <div className={stage} data-state="error">
        <Overlay role="alert">
          <ExclamationCircleIcon aria-hidden="true" className="size-7" />
          <p>No pudimos cargar la foto.</p>
          <button
            type="button"
            onClick={image.retry}
            className="inline-flex min-h-11 items-center rounded-xl bg-white/15 px-4 text-sm font-semibold text-white transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-white/25 motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            Reintentar
          </button>
        </Overlay>
      </div>
    )
  }

  if (image.status !== 'ready' || image.src === null || image.blob === null) {
    return (
      <div role="status" aria-busy="true" className={clsx(stage, 'bg-surface-2 motion-safe:animate-pulse')} data-state="loading">
        <span className="sr-only">Cargando la foto</span>
      </div>
    )
  }

  return (
    <div className={stage} data-state="ready">
      <img src={image.src} alt={alt} className="size-full object-cover" />
      {cameraName ? <CameraChip name={cameraName} /> : null}
      {cropPath ? <CropInset path={cropPath} label={cropLabel} /> : null}
      <button
        type="button"
        onClick={() => setEnlarged(true)}
        aria-label="Ampliar la foto"
        className="absolute right-3 bottom-3 flex size-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-black/70 motion-reduce:transition-none motion-reduce:active:scale-100"
      >
        <ArrowsPointingOutIcon aria-hidden="true" className="size-5" />
      </button>
      <ImageLightbox
        open={enlarged}
        onClose={() => setEnlarged(false)}
        src={image.src}
        blob={image.blob}
        alt={alt}
        downloadName={downloadName}
      />
    </div>
  )
}
