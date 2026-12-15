import { ExclamationCircleIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import { useState, type ReactNode } from 'react'
import { ImageLightbox } from '@/components/media/ImageLightbox'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'

interface FaceCaptureProps {
  /** Ruta de la imagen del rostro; el padre solo monta esto cuando el paso la tiene. */
  path: string
  /** Texto alternativo real del recorte. */
  alt: string
  /** Nombre base del archivo al descargar. */
  downloadName: string
}

const FRAME = 'flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-video text-white/70'

/**
 * Mejor captura del rostro de una persona: imagen secundaria junto a la foto del paso.
 * Carga y falla por su cuenta: un error aquí nunca rompe el resto del detalle.
 */
export function FaceCapture({ path, alt, downloadName }: FaceCaptureProps) {
  const image = useAuthenticatedImage(path)
  const [enlarged, setEnlarged] = useState(false)

  let frame: ReactNode
  let note: string
  if (image.status === 'ready' && image.src !== null && image.blob !== null) {
    note = `Se borra a los ${RETENTION_DAYS.images} días, igual que la foto del paso. Aquí no se muestra quién es la persona.`
    frame = (
      <button
        type="button"
        onClick={() => setEnlarged(true)}
        aria-label="Ampliar el rostro"
        className={`${FRAME} transition-[scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100`}
      >
        <img src={image.src} alt={alt} className="size-full object-cover" />
      </button>
    )
  } else if (image.status === 'not-found') {
    note = `El recorte ya no está disponible: se borra a los ${RETENTION_DAYS.images} días.`
    frame = (
      <div className={FRAME} data-state="deleted">
        <UserCircleIcon aria-hidden="true" className="size-8" />
      </div>
    )
  } else if (image.status === 'error') {
    note = 'No pudimos cargar el rostro.'
    frame = (
      <div className={FRAME} data-state="error">
        <ExclamationCircleIcon aria-hidden="true" className="size-8" />
      </div>
    )
  } else {
    note = 'Cargando el rostro…'
    frame = (
      <div role="status" aria-busy="true" className={`${FRAME} bg-surface-2 motion-safe:animate-pulse`} data-state="loading">
        <span className="sr-only">Cargando el rostro</span>
      </div>
    )
  }

  return (
    <section aria-label="Mejor captura del rostro" className="flex items-center gap-3.5 rounded-[14px] border border-hairline bg-surface-2/50 p-2.5">
      {frame}
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <h3 className="text-sm font-semibold text-fg">Mejor captura del rostro</h3>
        <p role={image.status === 'error' ? 'alert' : undefined} className="text-[13px] leading-snug text-fg-muted">
          {note}
        </p>
        {image.status === 'error' ? (
          <button
            type="button"
            onClick={image.retry}
            className="inline-flex min-h-11 items-center rounded-xl px-2 text-[13px] font-semibold text-accent transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            Reintentar
          </button>
        ) : null}
      </div>
      {image.status === 'ready' && image.src !== null && image.blob !== null ? (
        <ImageLightbox open={enlarged} onClose={() => setEnlarged(false)} src={image.src} blob={image.blob} alt={alt} downloadName={downloadName} />
      ) : null}
    </section>
  )
}
