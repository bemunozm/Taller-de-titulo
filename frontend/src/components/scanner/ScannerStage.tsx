import {
  ArrowPathIcon,
  ArrowsRightLeftIcon,
  BoltIcon,
  CameraIcon,
  CheckIcon,
  ClockIcon,
  LockClosedIcon,
  PencilSquareIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { CSSProperties, ComponentType, ReactNode, RefObject, SVGProps } from 'react'
import type { ReticleTone, ScannerStage as Stage } from '@/hooks/qrScannerMachine'
import type { QrCamera, QrCameraFacing } from '@/hooks/useQrCamera'
import type { ScanVerdict as ScanVerdictData } from '@/helpers/scanVerdict'
import { ScanVerdict } from './ScanVerdict'
import { STAGE_ICON_BUTTON, STAGE_MUTED_TEXT, STAGE_PILL_BUTTON, STAGE_PRIMARY_BUTTON } from './scannerStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const RETICLE_CLASSES: Record<ReticleTone, string> = {
  idle: 'text-pass-tone-accent',
  success: 'text-pass-tone-success',
  warning: 'text-pass-tone-warning',
  danger: 'text-pass-tone-danger',
}

const FACING_LABEL: Record<QrCameraFacing, string> = {
  rear: 'Cámara trasera',
  front: 'Cámara frontal',
  unknown: 'Cámara',
}

/** Lo que se anuncia de cada etapa; "encendiendo" y los errores de cámara ya tienen su propio aviso a la vista. */
const STAGE_STATUS: Record<Stage, string> = {
  permission: '',
  starting: '',
  searching: 'Cámara encendida, buscando un código',
  verifying: 'Leyendo el código',
  result: 'Lectura lista',
  registered: '',
  'camera-error': '',
}

const CORNERS = [
  'top-0 left-0 rounded-tl-[28px] border-t-4 border-l-4',
  'top-0 right-0 rounded-tr-[28px] border-t-4 border-r-4',
  'bottom-0 left-0 rounded-bl-[28px] border-b-4 border-l-4',
  'bottom-0 right-0 rounded-br-[28px] border-r-4 border-b-4',
] as const

interface ScannerStageProps {
  stage: Stage
  /** Contenedor donde `html5-qrcode` dibuja el video; siempre montado. */
  readerRef: RefObject<HTMLDivElement | null>
  camera: QrCamera
  reticleTone: ReticleTone
  /** Aviso de un QR ajeno: la cámara sigue buscando. */
  noticeVerdict: ScanVerdictData | null
  /** Celular: el visor va a pantalla completa y la hoja inferior tapa su parte baja. */
  compact: boolean
  /** Título que flota arriba a la izquierda (celular). */
  heading?: ReactNode
  /** Botón extra arriba a la derecha (celular: "Últimos registros"). */
  extraControl?: ReactNode
  onActivateCamera: () => void
  onManual: () => void
  className?: string
  style?: CSSProperties
}

/**
 * El visor: la cámara a todo el alto disponible sobre `bg-video`, con marco de
 * esquinas, línea de barrido, avisos y controles. Los estados de cámara
 * (permiso, encendiendo, bloqueada, sin cámara, falla) se explican aquí mismo,
 * siempre con una salida: escribir el código.
 */
export function ScannerStage({
  stage,
  readerRef,
  camera,
  reticleTone,
  noticeVerdict,
  compact,
  heading,
  extraControl,
  onActivateCamera,
  onManual,
  className,
  style,
}: ScannerStageProps) {
  const showReticle = stage === 'searching' || stage === 'verifying' || stage === 'result' || stage === 'registered'
  const isBusy = stage === 'verifying'
  const hasRead = stage === 'result' || stage === 'registered'

  return (
    <div
      style={style}
      className={clsx('relative isolate overflow-hidden bg-video text-white', compact ? 'rounded-none' : 'rounded-3xl', className)}
    >
      {/* html5-qrcode fija el ancho del video en píxeles: se fuerza a llenar el visor. */}
      <div
        ref={readerRef}
        aria-hidden="true"
        className="absolute inset-0 -z-10 [&>div]:size-full [&_video]:size-full! [&_video]:object-cover!"
      />
      {/* El video en vivo no se anuncia: el estado de la lectura sí. */}
      <p role="status" className="sr-only">
        {STAGE_STATUS[stage]}
      </p>

      {showReticle ? (
        <div
          aria-hidden="true"
          className={clsx(
            'pointer-events-none absolute left-1/2 aspect-square -translate-x-1/2 -translate-y-1/2 transition-colors duration-200',
            compact && (hasRead || isBusy) ? 'top-[24%] w-[min(52%,200px)]' : 'top-1/2 w-[min(70%,330px)] max-lg:top-[44%]',
            RETICLE_CLASSES[reticleTone],
          )}
        >
          {CORNERS.map((corner) => (
            <span key={corner} className={clsx('absolute size-12 border-current', corner)} />
          ))}
          {stage === 'searching' ? (
            <div className="absolute inset-x-3 inset-y-1 overflow-hidden motion-reduce:hidden">
              <div className="h-full animate-scan-sweep border-b-2 border-current bg-linear-to-b from-transparent to-current/25" />
            </div>
          ) : null}
        </div>
      ) : null}

      {stage === 'searching' && !compact ? (
        <p className="pointer-events-none absolute inset-x-0 top-[calc(50%+190px)] text-center text-[15px] font-medium">
          Pon el código dentro del marco
        </p>
      ) : null}
      {stage === 'searching' && compact ? (
        <p className="pointer-events-none absolute inset-x-0 top-[calc(44%+146px)] text-center text-[15px] font-medium">
          Pon el código dentro del marco
        </p>
      ) : null}

      <div className="absolute inset-x-4 top-3.5 flex items-center justify-between gap-3">
        {compact ? (
          <div className="min-w-0 text-2xl font-semibold tracking-tight">{heading}</div>
        ) : camera.status === 'running' ? (
          <span className="inline-flex h-7 items-center gap-2 rounded-full bg-black/45 px-3 text-xs font-semibold">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-pass-tone-success" />
            {FACING_LABEL[camera.facing]}
          </span>
        ) : (
          <span />
        )}

        {compact ? (
          <div className="flex items-center gap-2">
            {extraControl}
            <CameraButtons camera={camera} />
          </div>
        ) : hasRead || isBusy ? (
          <span
            className={clsx(
              'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-semibold',
              hasRead ? 'bg-success text-bg' : 'bg-black/45',
            )}
          >
            {hasRead ? <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={3} /> : null}
            {hasRead ? 'Código leído' : 'Verificando…'}
          </span>
        ) : null}
      </div>

      {noticeVerdict ? (
        <div className="absolute inset-x-4 bottom-20 mx-auto max-w-md">
          <ScanVerdict verdict={noticeVerdict} className="bg-surface text-fg shadow-card" />
        </div>
      ) : null}

      {stage === 'searching' || stage === 'verifying' ? (
        <div className="absolute inset-x-0 bottom-5 flex items-center justify-center gap-2.5">
          {!compact ? <CameraButtons camera={camera} /> : null}
          <button type="button" className={STAGE_PILL_BUTTON} onClick={onManual}>
            <PencilSquareIcon aria-hidden="true" className="size-[18px]" />
            Escribir el código
          </button>
        </div>
      ) : null}

      <CameraStateOverlay stage={stage} camera={camera} onActivateCamera={onActivateCamera} onManual={onManual} />
    </div>
  )
}

interface CameraButtonsProps {
  camera: QrCamera
}

/** Cambiar de cámara y linterna: solo aparecen si el equipo los ofrece. */
function CameraButtons({ camera }: CameraButtonsProps) {
  if (camera.status !== 'running') return null
  return (
    <>
      {camera.canSwitch ? (
        <button type="button" aria-label="Cambiar de cámara" className={STAGE_ICON_BUTTON} onClick={camera.switchCamera}>
          <ArrowsRightLeftIcon aria-hidden="true" className="size-5" />
        </button>
      ) : null}
      {camera.torchSupported ? (
        <button
          type="button"
          aria-label={camera.torchOn ? 'Apagar linterna' : 'Encender linterna'}
          className={clsx(STAGE_ICON_BUTTON, camera.torchOn && 'bg-pass-tone-warning! text-black')}
          onClick={() => void camera.toggleTorch()}
        >
          <BoltIcon aria-hidden="true" className="size-5" />
        </button>
      ) : null}
    </>
  )
}

interface CameraStateOverlayProps {
  stage: Stage
  camera: QrCamera
  onActivateCamera: () => void
  onManual: () => void
}

interface OverlayCopy {
  icon: Icon
  title: string
  description: string
}

function CameraStateOverlay({ stage, camera, onActivateCamera, onManual }: CameraStateOverlayProps) {
  if (stage === 'starting') {
    return (
      <div role="status" className={clsx('absolute inset-0 flex items-center justify-center text-sm', STAGE_MUTED_TEXT)}>
        Encendiendo la cámara…
      </div>
    )
  }

  if (stage === 'permission') {
    return (
      <OverlayShell icon={CameraIcon} title="Permite usar la cámara" description="El navegador te lo va a preguntar.">
        <button type="button" className={STAGE_PRIMARY_BUTTON} onClick={onActivateCamera}>
          Activar cámara
        </button>
        <button type="button" className={STAGE_PILL_BUTTON} onClick={onManual}>
          <PencilSquareIcon aria-hidden="true" className="size-[18px]" />
          Escribir el código
        </button>
      </OverlayShell>
    )
  }

  if (stage === 'camera-error') {
    const copy = ERROR_COPY[camera.errorKind ?? 'failed']
    return (
      <OverlayShell icon={copy.icon} title={copy.title} description={copy.description} alert>
        {camera.errorKind !== 'no-camera' ? (
          <button type="button" className={STAGE_PRIMARY_BUTTON} onClick={camera.retry}>
            <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
            Reintentar
          </button>
        ) : null}
        <button type="button" className={STAGE_PILL_BUTTON} onClick={onManual}>
          <PencilSquareIcon aria-hidden="true" className="size-[18px]" />
          Escribir el código
        </button>
      </OverlayShell>
    )
  }

  return null
}

const ERROR_COPY: Record<'denied' | 'no-camera' | 'failed', OverlayCopy> = {
  denied: {
    icon: LockClosedIcon,
    title: 'La cámara está bloqueada',
    description: 'Actívala en el candado de la barra de direcciones.',
  },
  'no-camera': {
    icon: CameraIcon,
    title: 'Este equipo no tiene cámara',
    description: 'Puedes escribir el código del pase.',
  },
  failed: {
    icon: ClockIcon,
    title: 'No pudimos encender la cámara',
    description: 'Puede que otra aplicación la esté usando.',
  },
}

interface OverlayShellProps extends OverlayCopy {
  alert?: boolean
  children: ReactNode
}

function OverlayShell({ icon: StateIcon, title, description, alert = false, children }: OverlayShellProps) {
  return (
    <div
      role={alert ? 'alert' : undefined}
      className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-video p-6 text-center"
    >
      <StateIcon aria-hidden="true" className="size-8 opacity-80" strokeWidth={1.7} />
      <h2 className="text-[15px] font-semibold">{title}</h2>
      <p className={clsx('max-w-xs text-[13px] leading-snug', STAGE_MUTED_TEXT)}>{description}</p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">{children}</div>
    </div>
  )
}
