import { ArrowDownIcon, ArrowLeftIcon, ArrowPathIcon, ArrowRightIcon, ArrowUpIcon, VideoCameraIcon, VideoCameraSlashIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef, type RefObject } from 'react'
import { describeCameraProblem, type CameraProblem } from '@/helpers/biometricMessages'
import type { FaceCameraStatus } from '@/hooks/useFaceCaptureSession'
import type { BiometricPose } from '@/types/biometrics'

interface FaceCameraPreviewProps {
  status: FaceCameraStatus
  videoRef: RefObject<HTMLVideoElement | null>
  /** La vista previa se pinta como espejo; lo que se envía no está volteado. */
  mirrored: boolean
  /** "Toma 2 de 5" (con "· opcional" si ya se cumplió el mínimo); `null` si no se muestra. */
  takeLabel: string | null
  /** Hay una foto en revisión: la imagen se atenúa y se avisa. */
  reviewing: boolean
  /** Pose pedida: dibuja una flecha hacia donde girar (la imagen es un espejo, así que "izquierda" es la izquierda de la pantalla). */
  pose: BiometricPose
  /** Enciende la cámara. Se llama solo desde un toque. */
  onStart: () => void
}

const ARROWS = { left: ArrowLeftIcon, right: ArrowRightIcon, up: ArrowUpIcon, down: ArrowDownIcon } as const
/** Las flechas van a un costado, fuera del óvalo: la de izquierda a la izquierda y las demás a la derecha. */
const ARROW_POSITION = {
  left: 'left-2.5 top-1/2 -translate-y-1/2',
  right: 'right-2.5 top-1/2 -translate-y-1/2',
  up: 'right-2.5 top-1/2 -translate-y-1/2',
  down: 'right-2.5 top-1/2 -translate-y-1/2',
} as const

/**
 * El recuadro es el elemento flexible de la captura: en celular toma el alto que sobra (con un mínimo) para que la
 * instrucción y las posiciones quepan sin scroll; en PC mantiene su proporción. El borde lo distingue del fondo
 * también en oscuro.
 */
const STAGE =
  'relative isolate flex min-h-[11.5rem] w-full flex-[1_1_16rem] items-center justify-center overflow-hidden rounded-3xl bg-video text-white ring-1 ring-white/20 ring-inset lg:aspect-4/5 lg:flex-none'

const START_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.97] motion-reduce:active:scale-100'

/**
 * El cuadro de la cámara. La cámara NUNCA se enciende sola: apagada, ofrece "Encender cámara"; con un problema
 * (bloqueada, sin cámara, ocupada) lo explica y ofrece "Reintentar". En vivo muestra el video espejado con el
 * óvalo guía y la etiqueta de la toma; mientras se revisa una foto se atenúa y lo anuncia.
 */
export function FaceCameraPreview({ status, videoRef, mirrored, takeLabel, reviewing, pose, onStart }: FaceCameraPreviewProps) {
  const startRef = useRef<HTMLButtonElement>(null)
  const previous = useRef<FaceCameraStatus>(status)

  // "Encender cámara" y "Reintentar" desaparecen mientras la cámara arranca: si el intento falla, el foco vuelve
  // al botón que lo pidió en vez de perderse en el <body>.
  useEffect(() => {
    const failedAfterStarting = previous.current === 'starting' && status !== 'live' && status !== 'starting'
    previous.current = status
    if (failedAfterStarting) startRef.current?.focus()
  }, [status])

  if (status === 'live') {
    const Arrow = pose === 'front' ? null : ARROWS[pose]
    return (
      <div className={STAGE}>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          aria-label="Vista previa de tu cámara"
          className={clsx('absolute inset-0 size-full object-cover transition-opacity duration-200 motion-reduce:transition-none', mirrored && '-scale-x-100', reviewing && 'opacity-45')}
        />
        <div aria-hidden="true" className="absolute top-[13%] left-1/2 aspect-[7/10] h-[80%] -translate-x-1/2 rounded-[50%] border-[3px] border-white/90 shadow-[0_0_0_9999px_rgb(0_0_0/0.22)]" />
        {Arrow ? <Arrow aria-hidden="true" className={clsx('absolute size-7 text-brand-light', ARROW_POSITION[pose as keyof typeof ARROW_POSITION])} /> : null}
        {takeLabel ? <span className="absolute top-2.5 left-2.5 rounded-full bg-black/60 px-3 py-1 text-xs font-semibold whitespace-nowrap text-white">{takeLabel}</span> : null}
        <div role="status" className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 justify-center empty:hidden">
          {reviewing ? (
            <p className="flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-sm font-semibold text-white">
              <span aria-hidden="true" className="size-4 rounded-full border-2 border-white/30 border-t-white motion-safe:animate-spin" />
              Revisando la foto…
            </p>
          ) : null}
        </div>
      </div>
    )
  }

  if (status === 'starting') {
    return (
      <div className={STAGE}>
        <p role="status" className="flex items-center gap-2 text-sm font-semibold">
          <span aria-hidden="true" className="size-4 rounded-full border-2 border-white/30 border-t-white motion-safe:animate-spin" />
          Encendiendo la cámara…
        </p>
      </div>
    )
  }

  if (status === 'idle') {
    return (
      <div className={STAGE}>
        <div className="flex flex-col items-center gap-3 px-6 text-center">
          <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-full bg-white/10">
            <VideoCameraSlashIcon className="size-6" />
          </span>
          <p className="text-base font-semibold">La cámara está apagada</p>
          <button ref={startRef} type="button" onClick={onStart} className={clsx(START_BUTTON, 'bg-brand text-brand-fg pointer-fine:hover:bg-brand-hover')}>
            <VideoCameraIcon aria-hidden="true" className="size-5" />
            Encender cámara
          </button>
        </div>
      </div>
    )
  }

  const problem: CameraProblem = status
  return (
    <div className={STAGE}>
      <div className="flex flex-col items-center gap-3 px-6 text-center">
        <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-full bg-white/10">
          <VideoCameraSlashIcon className="size-6 text-pass-tone-warning" />
        </span>
        <p role="status" className="max-w-xs text-sm leading-snug text-white/90">
          {describeCameraProblem(problem)}
        </p>
        <button ref={startRef} type="button" onClick={onStart} className={clsx(START_BUTTON, 'bg-white/15 text-white pointer-fine:hover:bg-white/25')}>
          <ArrowPathIcon aria-hidden="true" className="size-5" />
          Reintentar
        </button>
      </div>
    </div>
  )
}
