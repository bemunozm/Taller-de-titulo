import { useCallback, useEffect, useRef, type PointerEvent, type RefObject } from 'react'
import clsx from 'clsx'
import { CameraIcon, ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline'
import { CameraPlayer, type CameraPlayerHandle } from '@/components/CameraPlayer'
import { getCameraMount, getCameraName, getUnavailableReason } from '@/helpers/cameras'
import { resolveSwipe, type SwipeDirection } from '@/helpers/swipe'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { Camera } from '@/types/index'

/** Quién pidió el cambio: el teclado no anima el cambio de cámara. */
export type NavigationSource = 'keyboard' | 'pointer'

interface CameraStageProps {
  camera: Camera
  /** Posición de la cámara en la lista actual (desde 1). */
  position: number
  total: number
  onNavigate: (direction: SwipeDirection, source: NavigationSource) => void
  /** Funde la nueva cámara al entrar (cambio con el puntero o el dedo). */
  animateChange: boolean
  /** Alto del marco de video en escritorio (px), ya ajustado a la pantalla. Sin él, el marco es 16:9. */
  frameHeight?: number
  /** Para medir el pie de escritorio y descontarlo del alto disponible. */
  footerRef?: RefObject<HTMLDivElement | null>
}

interface SwipeStart {
  pointerId: number
  x: number
  y: number
  at: number
}

/** Teclas dentro de campos de texto o menús son de ellos, no de la vista. */
function isKeyboardClaimedByWidget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], [role="slider"], [role="radiogroup"]') !== null
}

const ARROW_BUTTON_CLASS = clsx(
  'absolute top-1/2 z-10 hidden size-12 -translate-y-1/2 items-center justify-center rounded-full lg:flex',
  'bg-[rgba(4,10,18,0.6)] text-white transition-[background-color,scale] duration-150 ease-(--ease-out)',
  'active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:bg-[rgba(4,10,18,0.85)]',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white',
)

/**
 * La cámara en grande. Cambia de cámara con las flechas del teclado, los
 * botones laterales (escritorio) o deslizando el dedo (celular); `F` alterna
 * la pantalla completa.
 */
export function CameraStage({ camera, position, total, onNavigate, animateChange, frameHeight, footerRef }: CameraStageProps) {
  const isDesktop = useIsDesktop()
  const playerRef = useRef<CameraPlayerHandle | null>(null)
  const swipeRef = useRef<SwipeStart | null>(null)
  const hasMultiple = total > 1
  const name = getCameraName(camera)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
      if (isKeyboardClaimedByWidget(event.target)) return

      if (event.key === 'ArrowLeft' && hasMultiple) onNavigate('previous', 'keyboard')
      else if (event.key === 'ArrowRight' && hasMultiple) onNavigate('next', 'keyboard')
      else if (event.key === 'f' || event.key === 'F') playerRef.current?.toggleFullscreen()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [hasMultiple, onNavigate])

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !hasMultiple) return
    swipeRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp }
  }

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = swipeRef.current
    swipeRef.current = null
    if (!start || start.pointerId !== event.pointerId) return

    const direction = resolveSwipe({
      dx: event.clientX - start.x,
      dy: event.clientY - start.y,
      elapsedMs: event.timeStamp - start.at,
    })
    if (direction) onNavigate(direction, 'pointer')
  }

  const handlePointerCancel = () => {
    swipeRef.current = null
  }

  const capturePhoto = useCallback(() => void playerRef.current?.capturePhoto(), [])

  return (
    <div className="min-w-0">
      {/* En celular el video va de borde a borde, respetando la zona segura lateral. */}
      <div className="-mx-4 max-lg:pr-[env(safe-area-inset-right)] max-lg:pl-[env(safe-area-inset-left)] lg:mx-0">
        <div
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          className="relative mx-auto aspect-video w-full max-w-[calc((100svh-9rem)*16/9)] touch-pan-y lg:max-w-none"
          style={isDesktop && frameHeight ? { height: frameHeight, aspectRatio: 'auto' } : undefined}
        >
          <div key={camera.id} className={clsx('size-full', animateChange && 'animate-camera-fade motion-reduce:animate-none')}>
            <CameraPlayer
              ref={playerRef}
              cameraId={getCameraMount(camera)}
              name={name}
              location={camera.location}
              variant="stage"
              quality="main"
              unavailableReason={getUnavailableReason(camera)}
              className="max-lg:rounded-none"
            />
          </div>

          {isDesktop && hasMultiple ? (
            <>
              <button
                type="button"
                aria-label="Cámara anterior"
                onClick={() => onNavigate('previous', 'pointer')}
                className={clsx(ARROW_BUTTON_CLASS, 'left-4')}
              >
                <ChevronLeftIcon aria-hidden="true" className="size-[22px]" strokeWidth={2.2} />
              </button>
              <button
                type="button"
                aria-label="Cámara siguiente"
                onClick={() => onNavigate('next', 'pointer')}
                className={clsx(ARROW_BUTTON_CLASS, 'right-4')}
              >
                <ChevronRightIcon aria-hidden="true" className="size-[22px]" strokeWidth={2.2} />
              </button>
            </>
          ) : null}

          {!isDesktop && hasMultiple ? (
            <span className="pointer-events-none absolute bottom-3.5 left-3.5 text-xs text-slate-200">
              {position} de {total}
            </span>
          ) : null}
        </div>
      </div>

      {isDesktop ? (
        <div ref={footerRef} className="mt-3 flex flex-wrap justify-between gap-x-3 gap-y-1 text-[13px] text-fg-muted">
          <span>
            Cámara {position} de {total}
          </span>
          <span className="hidden pointer-fine:inline">
            {hasMultiple ? 'Flechas ← → para cambiar de cámara · ' : ''}F para pantalla completa
          </span>
        </div>
      ) : (
        <div className="-mx-4 flex items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-base font-semibold text-fg">{name}</span>
            <span className="truncate text-[13px] text-fg-muted">
              {[camera.location, hasMultiple ? 'desliza para cambiar' : null].filter(Boolean).join(' · ')}
            </span>
          </div>
          <button
            type="button"
            aria-label={`Capturar foto de ${name}`}
            onClick={capturePhoto}
            className={clsx(
              'flex h-11 shrink-0 items-center gap-2 rounded-[10px] border border-border bg-surface px-3.5 text-sm font-semibold text-fg',
              'transition-[scale,background-color] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
            )}
          >
            <CameraIcon aria-hidden="true" className="size-[18px]" />
            Foto
          </button>
        </div>
      )}
    </div>
  )
}
