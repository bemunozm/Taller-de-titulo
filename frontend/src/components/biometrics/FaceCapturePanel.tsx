import { CheckIcon } from '@heroicons/react/16/solid'
import { ExclamationTriangleIcon, EyeIcon, SunIcon, UserIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { FaceCameraPreview } from '@/components/biometrics/FaceCameraPreview'
import { FaceDebugPanel } from '@/components/biometrics/FaceDebugPanel'
import { PoseChips } from '@/components/biometrics/PoseChips'
import { AUTO_CAPTURE_NOTE, POSE_INSTRUCTIONS } from '@/helpers/biometricMessages'
import type { FaceCaptureController } from '@/hooks/useFaceCaptureController'
import { useIsDesktop } from '@/hooks/useMediaQuery'

interface FaceCapturePanelProps {
  controller: FaceCaptureController
  /** Muestra "Tu rostro ya quedó registrado" al cumplir el mínimo (el asistente sí; Mi perfil no). */
  completeBanner?: boolean
}

const HINTS = [
  { icon: SunIcon, text: 'Busca buena luz, sin ventana detrás' },
  { icon: EyeIcon, text: 'Sin lentes de sol ni gorro' },
  { icon: UserIcon, text: 'Solo tú frente a la cámara' },
] as const

/**
 * La captura: cámara, aviso en línea (rechazos y errores van aquí, sin ventanas ni avisos flotantes), la
 * instrucción de la pose y las posiciones. En celular la cámara es el único elemento flexible (toma el alto que
 * sobra, con un mínimo) y todo lo demás queda a su alto: así cartel, aviso, instrucción y posiciones caben sin
 * scroll. Para eso el contenedor debe darle un alto definido (`fill` del paso, o el cuerpo de la hoja). En PC va en dos columnas. El botón de
 * tomar la foto NO está aquí: lo pinta quien la contiene con `controller.primary` y `controller.primaryRef`.
 */
export function FaceCapturePanel({ controller, completeBanner = true }: FaceCapturePanelProps) {
  const { session, progress, state, notice, isLocked, takeLabel } = controller
  const desktop = useIsDesktop()
  const live = session.cameraStatus === 'live'
  const frontPending = !state.enrollments.some((entry) => entry.pose === 'front')
  const remainingOptional = progress.pending.length

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-none lg:gap-4">
      {completeBanner && progress.complete ? (
        <div className="flex items-start gap-2.5 rounded-2xl border border-success/30 bg-success/10 px-3.5 py-2.5">
          <span aria-hidden="true" className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-success/20 text-success">
            <CheckIcon className="size-3.5" />
          </span>
          <div className="flex min-w-0 flex-col">
            <p className="text-[15px] leading-snug font-semibold text-fg">Tu rostro ya quedó registrado</p>
            <p className="text-[13px] leading-snug text-fg-muted">
              {remainingOptional > 0 ? `Puedes sumar ${remainingOptional === 1 ? '1 toma más' : `${remainingOptional} tomas más`} (opcional).` : 'Ya tienes todas las tomas.'}
            </p>
          </div>
        </div>
      ) : null}

      {controller.debug ? <FaceDebugPanel info={controller.debug} /> : null}

      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:flex-none lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] lg:items-start lg:gap-8">
        <FaceCameraPreview
          status={session.cameraStatus}
          videoRef={session.videoRef}
          mirrored={session.mirrored}
          takeLabel={live ? takeLabel : null}
          reviewing={session.sending}
          pose={session.currentPose}
          guide={controller.guide}
          onStart={session.start}
        />

        <div className="flex min-w-0 flex-col gap-3 lg:gap-4">
          <div role="status" className="order-1 empty:hidden lg:order-2">
            {notice ? (
              <p
                className={clsx(
                  'flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 text-[13px] leading-snug font-medium text-fg motion-safe:animate-char-in lg:px-4 lg:py-3 lg:text-sm',
                  notice.tone === 'warning' ? 'bg-warning/12' : 'bg-success/12',
                )}
              >
                {notice.tone === 'warning' ? (
                  <ExclamationTriangleIcon aria-hidden="true" className="mt-px size-5 shrink-0 text-warning" />
                ) : (
                  <CheckIcon aria-hidden="true" className="mt-px size-5 shrink-0 text-success" />
                )}
                {notice.text}
              </p>
            ) : null}
          </div>

          <h2 className={clsx('order-2 text-lg leading-snug font-semibold text-fg lg:order-1 lg:text-2xl', !live && 'max-lg:hidden')}>{POSE_INSTRUCTIONS[session.currentPose]}</h2>

          {live && controller.guide.status === 'ready' ? (
            <p data-testid="auto-capture-note" className="order-2 -mt-1.5 text-[13px] leading-snug text-fg-muted lg:order-1 lg:-mt-2 lg:text-sm">
              {AUTO_CAPTURE_NOTE}
            </p>
          ) : null}

          {!live ? (
            <ul className="order-3 flex flex-col gap-2 text-[13px] text-fg-muted lg:gap-2.5 lg:text-sm">
              {HINTS.map(({ icon: HintIcon, text }) => (
                <li key={text} className="flex items-center gap-3">
                  <HintIcon aria-hidden="true" className="size-5 shrink-0" />
                  {text}
                </li>
              ))}
            </ul>
          ) : null}

          <div className="order-4 flex flex-col gap-2">
            <PoseChips
              variant={desktop ? 'list' : 'chips'}
              poses={state.poses}
              current={session.currentPose}
              states={session.poseStates}
              isLocked={isLocked}
              onSelect={session.selectPose}
              disabled={session.sending}
            />
            {frontPending ? <p className="text-[13px] text-fg-muted">Se desbloquean después de la toma de frente</p> : null}
          </div>
        </div>
      </div>
    </div>
  )
}
