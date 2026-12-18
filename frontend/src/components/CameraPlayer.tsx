import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import clsx from 'clsx'
import {
  ArrowPathIcon,
  ArrowsPointingOutIcon,
  CameraIcon,
  CheckIcon,
  ExclamationCircleIcon,
  LockClosedIcon,
  NoSymbolIcon,
  VideoCameraSlashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { PlayIcon } from '@heroicons/react/24/solid'
import { buildCaptureFilename, captureVideoFrame, downloadCapture } from '@/helpers/cameraCapture'
import { CONTROLS_HIDE_DELAY_MS, FLASH_DURATION_MS, NOTICE_DURATION_MS } from '@/helpers/cameraPlayerTiming'
import type { CameraUnavailableReason } from '@/helpers/cameras'
import { useAutoHide } from '@/hooks/useAutoHide'
import { useFullscreen } from '@/hooks/useFullscreen'
import { useViewportGate } from '@/hooks/useViewportGate'
import { useWhepStream, WHEP_MAX_RETRIES, type WhepNegotiator } from '@/hooks/useWhepStream'
import type { StreamQuality } from '@/types/index'

/**
 * - `tile`: cuadro de un mosaico (nombre abajo; al pasar el cursor, foto y ampliar).
 * - `stage`: la cámara en grande (nombre arriba; foto y pantalla completa).
 * - `minimal`: solo el video, sin nombre ni controles (editor de zonas).
 */
export type CameraPlayerVariant = 'tile' | 'stage' | 'minimal'

export interface CameraPlayerHandle {
  /** Descarga el cuadro actual como PNG; avisa dentro del visor si no hay imagen. */
  capturePhoto: () => Promise<void>
  toggleFullscreen: () => void
  /** Vuelve a conectar desde cero (tras agotar los reintentos). */
  retry: () => void
}

export interface CameraPlayerProps {
  /** Id o `mountPath` de la cámara en el servidor de medios. */
  cameraId: string
  name?: string
  location?: string
  variant?: CameraPlayerVariant
  /** @deprecated Usa `variant="minimal"`. */
  minimal?: boolean
  /** Por defecto: `cover` en `tile`, `contain` en `stage`. En pantalla completa siempre `contain`. */
  objectFit?: 'cover' | 'contain'
  /** Si viene, el visor no se conecta y explica que la cámara está desactivada. */
  unavailableReason?: CameraUnavailableReason | null
  /** Suelta la conexión mientras el visor está fuera de pantalla o la pestaña oculta. Por defecto sí, salvo en `minimal`. */
  autoPause?: boolean
  /** Retardo (ms) antes de la primera conexión, para escalonar los cuadros de un mosaico. */
  startDelayMs?: number
  /** Calidad del video; la decide quien monta el visor (mosaico `sub`, el resto `main`). Por defecto `main`. */
  quality?: StreamQuality
  /** En `tile`: clic en el cuadro y botón "Ampliar". */
  onExpand?: () => void
  className?: string
  /** Da acceso al elemento `<video>` (p. ej. para leer su tamaño real y dibujar encima). */
  videoRef?: Ref<HTMLVideoElement>
  /** Avisa cada vez que cambia lo que muestra el visor. */
  onStatusChange?: (status: CameraPlayerStatus) => void
  /** Negociación WHEP propia (cámaras de la entrada en una llamada directa); por defecto `/streams/whep`. */
  negotiate?: WhepNegotiator
  ref?: Ref<CameraPlayerHandle>
}

type PlayerView = 'unavailable' | 'paused' | 'connecting' | 'reconnecting' | 'failed' | 'live'

/** Lo que muestra el visor; también es el valor de su atributo `data-status`. */
export type CameraPlayerStatus = PlayerView
type NoticeKind = 'saved' | 'no-frame' | 'error'

const NOTICE_TEXT: Record<NoticeKind, string> = {
  saved: 'Foto guardada',
  'no-frame': 'La cámara aún no muestra imagen',
  error: 'No se pudo guardar la foto',
}

const FOCUS_ON_VIDEO =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none'

const CONTROL_BASE = clsx(
  'inline-flex h-11 min-w-11 items-center justify-center gap-2 rounded-[10px] text-sm font-semibold',
  'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:active:scale-100',
  FOCUS_ON_VIDEO,
)
const CONTROL_DARK = clsx(CONTROL_BASE, 'bg-[rgba(4,10,18,0.6)] text-white pointer-fine:hover:bg-[rgba(4,10,18,0.85)]')
const CONTROL_LIGHT = clsx(CONTROL_BASE, 'bg-white px-3 text-[#0b1f33] pointer-fine:hover:bg-slate-100')

function deriveView(
  unavailableReason: CameraUnavailableReason | null,
  gateActive: boolean,
  status: ReturnType<typeof useWhepStream>['status'],
): PlayerView {
  if (unavailableReason) return 'unavailable'
  if (!gateActive) return 'paused'
  return status === 'idle' ? 'connecting' : status
}

interface StateMessageProps {
  icon: ReactNode
  children: ReactNode
}

function StateMessage({ icon, children }: StateMessageProps) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 pb-8 text-center text-sm text-slate-200">
      {icon}
      {children}
    </div>
  )
}

export function CameraPlayer({
  cameraId,
  name,
  location,
  variant: variantProp,
  minimal = false,
  objectFit,
  unavailableReason = null,
  autoPause,
  startDelayMs,
  quality,
  onExpand,
  className,
  videoRef: videoRefProp,
  onStatusChange,
  negotiate,
  ref,
}: CameraPlayerProps) {
  const variant: CameraPlayerVariant = minimal ? 'minimal' : (variantProp ?? 'stage')
  const isMinimal = variant === 'minimal'
  const isTile = variant === 'tile'

  const containerRef = useRef<HTMLDivElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const setVideoElement = useCallback(
    (element: HTMLVideoElement | null) => {
      videoRef.current = element
      if (typeof videoRefProp === 'function') videoRefProp(element)
      else if (videoRefProp) videoRefProp.current = element
    },
    [videoRefProp],
  )

  const gateActive = useViewportGate(containerRef, autoPause ?? !isMinimal)
  const streamEnabled = unavailableReason === null && gateActive
  const stream = useWhepStream({
    cameraId,
    enabled: streamEnabled,
    videoRef,
    startDelayMs: isMinimal ? 0 : startDelayMs,
    quality,
    negotiate,
  })
  const { isFullscreen, canFullscreen, toggle: toggleFullscreen } = useFullscreen(containerRef, videoRef)
  const controls = useAutoHide(CONTROLS_HIDE_DELAY_MS)

  // "En pausa" solo tiene sentido si el visor ya estuvo conectado; antes es solo "aún no le toca".
  const [hasBeenActive, setHasBeenActive] = useState(false)
  useEffect(() => {
    if (streamEnabled) setHasBeenActive(true)
  }, [streamEnabled])

  const [notice, setNotice] = useState<NoticeKind | null>(null)
  const [flash, setFlash] = useState(false)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(
    () => () => {
      clearTimeout(noticeTimerRef.current)
      clearTimeout(flashTimerRef.current)
    },
    [],
  )

  const showNotice = useCallback((kind: NoticeKind) => {
    setNotice(kind)
    clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setNotice(null), NOTICE_DURATION_MS)
  }, [])

  const view = deriveView(unavailableReason, gateActive, stream.status)

  const onStatusChangeRef = useRef(onStatusChange)
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange
  })
  useEffect(() => {
    onStatusChangeRef.current?.(view)
  }, [view])
  const displayName = name?.trim() ? name : undefined

  const capturePhoto = useCallback(async () => {
    const video = videoRef.current
    try {
      const blob = view === 'live' && video ? await captureVideoFrame(video) : null
      if (!blob) {
        showNotice('no-frame')
        return
      }
      downloadCapture(blob, buildCaptureFilename(displayName ?? cameraId))

      setFlash(true)
      clearTimeout(flashTimerRef.current)
      flashTimerRef.current = setTimeout(() => setFlash(false), FLASH_DURATION_MS)
      showNotice('saved')
    } catch {
      showNotice('error')
    }
  }, [view, displayName, cameraId, showNotice])

  const retryStream = stream.retry
  useImperativeHandle(ref, () => ({ capturePhoto, toggleFullscreen, retry: retryStream }), [capturePhoto, toggleFullscreen, retryStream])

  const handleSurfaceClick = () => {
    if (isMinimal) return
    if (isTile && onExpand) onExpand()
    else controls.show()
  }

  const fit = isFullscreen ? 'contain' : (objectFit ?? (isTile ? 'cover' : 'contain'))
  const showTopCaption = !isTile && !isMinimal
  const hasCaption = !isMinimal && displayName !== undefined && view !== 'failed'
  const showLiveMark = view === 'live' && !isMinimal
  const dimmed = view === 'reconnecting' || (view === 'paused' && hasBeenActive)
  const opaqueBackdrop = view === 'failed' || view === 'unavailable'

  // La foto solo se ofrece en la vista de una cámara: en el mosaico el cuadro puede ser el sub-stream y el botón variaría de un cuadro a otro.
  const showCapture = variant === 'stage' && view === 'live'
  const showExpand = isTile && onExpand !== undefined
  const showFullscreen = !isMinimal && !showExpand && canFullscreen && (view !== 'unavailable' || isFullscreen)
  const hasControls = showCapture || showExpand || showFullscreen

  const controlsPosition = isFullscreen ? 'top-3 right-3' : 'bottom-2.5 right-3'
  const controlsVisibility = controls.visible
    ? 'opacity-100'
    : 'pointer-events-none opacity-0 group-hover/player:pointer-events-auto group-hover/player:opacity-100 group-has-[:focus-visible]/player:pointer-events-auto group-has-[:focus-visible]/player:opacity-100'

  return (
    <div
      ref={containerRef}
      role={isMinimal ? undefined : 'group'}
      aria-label={isMinimal || !displayName ? undefined : `Cámara ${displayName}`}
      data-status={view}
      onClick={handleSurfaceClick}
      className={clsx(
        'group/player @container relative isolate size-full overflow-hidden bg-video text-white',
        !isMinimal && 'select-none has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
        isFullscreen ? 'rounded-none' : variant === 'tile' ? 'rounded-xl' : variant === 'stage' ? 'rounded-[14px]' : null,
        isTile && onExpand && 'cursor-pointer',
        className,
      )}
    >
      <video
        ref={setVideoElement}
        autoPlay
        playsInline
        muted
        disablePictureInPicture
        aria-label={displayName ? `Transmisión en vivo de ${displayName}` : undefined}
        className={clsx('absolute inset-0 size-full', fit === 'cover' ? 'object-cover' : 'object-contain')}
      />

      {opaqueBackdrop ? <div aria-hidden="true" className="absolute inset-0 bg-[#0c1622]" /> : null}
      {dimmed ? <div aria-hidden="true" className="absolute inset-0 bg-[rgba(4,10,18,0.6)]" /> : null}

      {/* Degradados para que el texto se lea sobre cualquier imagen. */}
      {hasCaption && view !== 'unavailable' && view !== 'connecting' ? (
        <div
          aria-hidden="true"
          className={clsx(
            'pointer-events-none absolute inset-x-0',
            showTopCaption
              ? 'top-0 h-24 bg-linear-to-b from-[rgba(4,10,18,0.7)] to-transparent'
              : 'bottom-0 h-20 bg-linear-to-t from-[rgba(4,10,18,0.8)] to-transparent',
          )}
        />
      ) : null}

      {hasCaption ? (
        showTopCaption ? (
          <div className="pointer-events-none absolute top-3 left-3.5 flex flex-col gap-0.5 lg:top-4 lg:left-5">
            {showLiveMark ? (
              <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] lg:text-xs">
                <span aria-hidden="true" className="size-2 rounded-full bg-[#35d07f]" />
                EN VIVO
              </span>
            ) : null}
            <span className={clsx('truncate text-sm font-semibold lg:text-lg', !isFullscreen && 'max-lg:hidden')}>
              {displayName}
            </span>
            {location ? (
              <span className={clsx('truncate text-[13px] text-slate-300', !isFullscreen && 'max-lg:hidden')}>
                {location}
              </span>
            ) : null}
          </div>
        ) : (
          <>
            {showLiveMark ? (
              <span aria-hidden="true" className="pointer-events-none absolute top-3 left-3 size-2 rounded-full bg-[#35d07f]" />
            ) : null}
            <div className="pointer-events-none absolute inset-x-3 bottom-2.5 flex flex-col gap-px @sm:inset-x-3.5 @sm:bottom-3">
              <span className="truncate text-[13px] font-semibold @sm:text-sm">{displayName}</span>
              {location ? <span className="truncate text-[11px] text-slate-300 @sm:text-xs">{location}</span> : null}
            </div>
          </>
        )
      ) : null}

      {/* Un único lugar de anuncios para lectores de pantalla: estado del visor y avisos de foto. */}
      <div role="status" aria-live="polite" className="pointer-events-none absolute inset-0">
        {view === 'connecting' ? (
          <StateMessage icon={<ArrowPathIcon aria-hidden="true" className="size-6 animate-spin text-sky-300 motion-reduce:animate-none" />}>
            Conectando…
          </StateMessage>
        ) : null}

        {view === 'reconnecting' ? (
          <StateMessage icon={<ArrowPathIcon aria-hidden="true" className="size-6 animate-spin text-sky-300 motion-reduce:animate-none" />}>
            Reconectando, intento {stream.attempt} de {WHEP_MAX_RETRIES}
          </StateMessage>
        ) : null}

        {view === 'paused' && hasBeenActive ? (
          <StateMessage icon={<PlayIcon aria-hidden="true" className="size-6 text-white" />}>
            <span>
              En pausa<span className="hidden @xs:inline"> para ahorrar datos</span>
            </span>
          </StateMessage>
        ) : null}

        {view === 'unavailable' ? (
          <StateMessage icon={<NoSymbolIcon aria-hidden="true" className="size-6 text-slate-400" />}>
            Cámara desactivada
          </StateMessage>
        ) : null}

        {view === 'failed' && stream.failure === 'forbidden' ? (
          <StateMessage icon={<LockClosedIcon aria-hidden="true" className="size-6 text-slate-400" />}>
            No tienes acceso a esta cámara
          </StateMessage>
        ) : null}

        {view === 'failed' && stream.failure !== 'forbidden' ? (
          <StateMessage icon={<VideoCameraSlashIcon aria-hidden="true" className="size-6 text-[#f0a0a5]" />}>
            <span>
              <strong className="font-semibold">{displayName ?? 'La cámara'}</strong> sin conexión
            </span>
            {isMinimal ? null : (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  stream.retry()
                }}
                className={clsx(
                  CONTROL_BASE,
                  'pointer-events-auto mt-1 border border-[#5c6f84] px-4 text-white pointer-fine:hover:bg-white/10',
                )}
              >
                Reintentar
              </button>
            )}
          </StateMessage>
        ) : null}

        {notice ? (
          <div
            className={clsx(
              'absolute right-3 flex h-9 items-center gap-2 rounded-[10px] bg-white px-3 text-sm font-semibold text-[#0b1f33]',
              isFullscreen ? 'top-16' : 'top-3',
            )}
          >
            {notice === 'saved' ? (
              <CheckIcon aria-hidden="true" className="size-4 text-[#1a8a4e]" strokeWidth={3} />
            ) : (
              <ExclamationCircleIcon aria-hidden="true" className="size-4 text-[#b4232c]" strokeWidth={2.4} />
            )}
            {NOTICE_TEXT[notice]}
          </div>
        ) : null}
      </div>

      {/* Destello de la captura. */}
      <div
        aria-hidden="true"
        className={clsx(
          'pointer-events-none absolute inset-0 rounded-[inherit] ring-[3px] ring-white ring-inset transition-opacity duration-150 ease-(--ease-out) motion-reduce:hidden',
          flash ? 'opacity-100' : 'opacity-0',
        )}
      />

      {hasControls ? (
        <div
          onClick={(event) => event.stopPropagation()}
          className={clsx(
            'absolute z-10 flex gap-2 transition-opacity duration-150 ease-(--ease-out) motion-reduce:transition-none',
            controlsPosition,
            controlsVisibility,
          )}
        >
          {showCapture ? (
            <button
              type="button"
              aria-label="Capturar foto"
              onClick={() => void capturePhoto()}
              className={clsx(
                variant === 'stage' && !isFullscreen
                  ? clsx(CONTROL_LIGHT, 'max-lg:hidden')
                  : CONTROL_DARK,
              )}
            >
              <CameraIcon aria-hidden="true" className="size-[18px]" />
              {variant === 'stage' && !isFullscreen ? <span>Capturar foto</span> : null}
            </button>
          ) : null}

          {showExpand ? (
            <button type="button" aria-label="Ampliar cámara" onClick={onExpand} className={CONTROL_LIGHT}>
              <ArrowsPointingOutIcon aria-hidden="true" className="size-[18px]" />
            </button>
          ) : null}

          {showFullscreen ? (
            <button
              type="button"
              aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              onClick={toggleFullscreen}
              className={CONTROL_DARK}
            >
              {isFullscreen ? (
                <XMarkIcon aria-hidden="true" className="size-[18px]" />
              ) : (
                <ArrowsPointingOutIcon aria-hidden="true" className="size-[18px]" />
              )}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

// ZoneEditor (y sus pruebas, que simulan este módulo) lo importan por defecto.
export default CameraPlayer
