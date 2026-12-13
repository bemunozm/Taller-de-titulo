import { ArrowsPointingOutIcon, ExclamationCircleIcon, PhotoIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { ImageLightbox } from '@/components/media/ImageLightbox'
import { DETAIL } from '@/helpers/faceReviewViewText'
import type { AuthenticatedImage } from '@/hooks/useAuthenticatedImage'

const RETRY_BUTTON =
  'inline-flex min-h-11 items-center rounded-xl bg-white/15 px-4 text-sm font-semibold text-white transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-white/25 motion-reduce:transition-none motion-reduce:active:scale-100'

const ENLARGE_BUTTON =
  'inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-black/70 px-3 text-sm font-semibold text-white transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-black/80 motion-reduce:transition-none motion-reduce:active:scale-100'

function StageMessage({ icon: Icon, role, children }: { icon: typeof PhotoIcon; role?: 'alert' | 'status'; children: ReactNode }) {
  return (
    <div role={role} className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm text-white/80">
      <Icon aria-hidden="true" className="size-7" />
      {children}
    </div>
  )
}

interface PhotoStageProps {
  image: AuthenticatedImage
  /** El listado dice que el paso tiene foto. */
  hasSnapshot: boolean
  cameraName: string
}

/** Foto del paso (cuadro completo). Se carga solo para el paso elegido: `image` viene vacío para los demás. */
export function PhotoStage({ image, hasSnapshot, cameraName }: PhotoStageProps) {
  const [enlarged, setEnlarged] = useState(false)
  const stage = 'relative aspect-video max-h-[300px] w-full overflow-hidden rounded-2xl bg-video text-white'

  if (!hasSnapshot || image.status === 'not-found') {
    return (
      <div className={stage} data-state={hasSnapshot ? 'deleted' : 'never'}>
        <StageMessage icon={PhotoIcon} role="status">
          <p>{hasSnapshot ? DETAIL.photoDeleted : DETAIL.photoMissing}</p>
        </StageMessage>
      </div>
    )
  }
  if (image.status === 'error') {
    return (
      <div className={stage} data-state="error">
        <StageMessage icon={ExclamationCircleIcon} role="alert">
          <p>{DETAIL.photoError}</p>
          <button type="button" onClick={image.retry} className={RETRY_BUTTON}>
            {DETAIL.retry}
          </button>
        </StageMessage>
      </div>
    )
  }
  if (image.status !== 'ready' || image.src === null || image.blob === null) {
    return (
      <div role="status" aria-busy="true" className={clsx(stage, 'bg-surface-2 motion-safe:animate-pulse')} data-state="loading">
        <span className="sr-only">{DETAIL.photoLoading}</span>
      </div>
    )
  }
  const alt = DETAIL.photoAlt(cameraName)
  return (
    <div className={stage} data-state="ready">
      <img src={image.src} alt={alt} className="size-full object-contain" />
      <span className="absolute top-3 left-3 rounded-full bg-black/70 px-2.5 py-1 text-xs font-semibold text-white">{DETAIL.photoTag}</span>
      <button type="button" onClick={() => setEnlarged(true)} aria-label={DETAIL.enlargePhoto} className={clsx(ENLARGE_BUTTON, 'absolute right-3 bottom-3')}>
        <ArrowsPointingOutIcon aria-hidden="true" className="size-4" />
        {DETAIL.enlarge}
      </button>
      <ImageLightbox open={enlarged} onClose={() => setEnlarged(false)} src={image.src} blob={image.blob} alt={alt} downloadName="foto-del-paso" allowDownload={false} />
    </div>
  )
}

interface CropFrameProps {
  image: AuthenticatedImage
  /** El listado dice que el paso tiene recorte. */
  hasFace: boolean
}

/** Recorte del rostro. Sin recorte (nunca hubo, se borró o 404) muestra un marcador, no una imagen rota. */
export function CropFrame({ image, hasFace }: CropFrameProps) {
  const [enlarged, setEnlarged] = useState(false)
  const frame = 'relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-2xl text-white'

  let content: ReactNode
  if (!hasFace || image.status === 'not-found') {
    content = (
      <div role="status" data-state="missing" className="flex aspect-square w-full flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-border bg-surface-2 px-3 text-center text-fg-muted">
        <PhotoIcon aria-hidden="true" className="size-6" />
        <p className="text-[13px] font-semibold text-fg">{DETAIL.cropMissingTitle}</p>
        <p className="text-xs leading-snug">{DETAIL.cropMissingBody}</p>
      </div>
    )
  } else if (image.status === 'error') {
    content = (
      <div className={clsx(frame, 'flex-col gap-1 bg-video')} data-state="error">
        <div role="alert" className="flex flex-col items-center gap-1.5 px-2 text-center text-xs text-white/80">
          <ExclamationCircleIcon aria-hidden="true" className="size-6" />
          <p>{DETAIL.cropError}</p>
          <button type="button" onClick={image.retry} className={RETRY_BUTTON}>
            {DETAIL.retry}
          </button>
        </div>
      </div>
    )
  } else if (image.status !== 'ready' || image.src === null || image.blob === null) {
    content = (
      <div role="status" aria-busy="true" className={clsx(frame, 'bg-surface-2 motion-safe:animate-pulse')} data-state="loading">
        <span className="sr-only">{DETAIL.cropLoading}</span>
        <UserCircleIcon aria-hidden="true" className="size-10 text-fg-muted/50" />
      </div>
    )
  } else {
    content = (
      <>
        <button
          type="button"
          onClick={() => setEnlarged(true)}
          aria-label={DETAIL.enlargeCrop}
          data-state="ready"
          className={clsx(frame, 'group bg-video transition-[scale] duration-150 ease-(--ease-out) active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100')}
        >
          <img src={image.src} alt={DETAIL.cropAlt} className="size-full object-cover" />
          <span aria-hidden="true" className="absolute right-2 bottom-2 flex size-8 items-center justify-center rounded-lg bg-black/70">
            <ArrowsPointingOutIcon className="size-4" />
          </span>
        </button>
        <ImageLightbox open={enlarged} onClose={() => setEnlarged(false)} src={image.src} blob={image.blob} alt={DETAIL.cropAlt} downloadName="recorte-del-rostro" allowDownload={false} />
      </>
    )
  }

  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      {content}
      <figcaption className="text-[13px] text-fg-muted">{DETAIL.cropCaption}</figcaption>
    </figure>
  )
}
