import { useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { PhotoIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { useAuthenticatedImage, type AuthenticatedImageStatus } from '@/hooks/useAuthenticatedImage'
import { ImageLightbox } from './ImageLightbox'

export interface ImagePlaceholderState {
  /** Estado sin imagen cargada: `empty` (no hay), `loading`, `error` o `not-found`. */
  status: Exclude<AuthenticatedImageStatus, 'ready'>
  retry: () => void
}

interface AuthenticatedImageProps {
  /** Ruta de la imagen en la API, o `null` si el recurso no tiene (no se pide nada). */
  path: string | null | undefined
  /** Texto alternativo real de la imagen. */
  alt: string
  /** Clases del `<img>`. */
  className?: string
  /** Clases de los avisos de carga, error y "sin imagen". */
  placeholderClassName?: string
  /** Aviso cuando el recurso no tiene imagen. */
  emptyMessage?: string
  /** Permite ampliar la imagen en un diálogo, con descarga. */
  expandable?: boolean
  /** Nombre base del archivo al descargar (sin extensión). */
  downloadName?: string
  /** Reemplaza los avisos por defecto (p. ej. sobre un fondo oscuro). */
  renderPlaceholder?: (state: ImagePlaceholderState) => ReactNode
}

const PLACEHOLDER_BASE =
  'flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-100 p-8 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400'

function DefaultPlaceholder({
  state,
  emptyMessage,
  className,
}: {
  state: ImagePlaceholderState
  emptyMessage: string
  className?: string
}) {
  const classes = clsx(PLACEHOLDER_BASE, className)
  if (state.status === 'loading') {
    return (
      <div role="status" className={clsx(classes, 'motion-safe:animate-pulse')}>
        <PhotoIcon className="size-6" aria-hidden="true" />
        Cargando imagen…
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className={classes}>
        <p>No se pudo cargar la imagen.</p>
        <Button outline onClick={state.retry}>
          Reintentar
        </Button>
      </div>
    )
  }
  return (
    <div role="status" className={classes}>
      <PhotoIcon className="size-6" aria-hidden="true" />
      {state.status === 'not-found' ? 'La imagen ya no está disponible.' : emptyMessage}
    </div>
  )
}

/**
 * Imagen protegida por sesión: la pide con el cliente HTTP del proyecto
 * (credenciales incluidas) y la muestra desde un object URL. Es el único
 * mecanismo del frontend para mostrar fotos del backend.
 */
export function AuthenticatedImage({
  path,
  alt,
  className,
  placeholderClassName,
  emptyMessage = 'Sin imagen disponible',
  expandable = false,
  downloadName = 'imagen',
  renderPlaceholder,
}: AuthenticatedImageProps) {
  const image = useAuthenticatedImage(path)
  const [expanded, setExpanded] = useState(false)

  if (image.status !== 'ready' || image.src === null || image.blob === null) {
    const state: ImagePlaceholderState = {
      status: image.status === 'ready' ? 'loading' : image.status,
      retry: image.retry,
    }
    return renderPlaceholder ? (
      <>{renderPlaceholder(state)}</>
    ) : (
      <DefaultPlaceholder state={state} emptyMessage={emptyMessage} className={placeholderClassName} />
    )
  }

  if (!expandable) {
    return <img src={image.src} alt={alt} className={className} />
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={`Ampliar imagen: ${alt}`}
        title="Ampliar"
        className="block w-full cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
      >
        <img src={image.src} alt={alt} className={className} />
      </button>
      <ImageLightbox
        open={expanded}
        onClose={() => setExpanded(false)}
        src={image.src}
        blob={image.blob}
        alt={alt}
        downloadName={downloadName}
      />
    </>
  )
}
