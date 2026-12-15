import { useRef, useState } from 'react'
import { ArrowLeftIcon, PencilSquareIcon, QrCodeIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { KioskCodeEntry } from '@/components/concierge/KioskCodeEntry'
import { KioskNotice } from '@/components/concierge/KioskNotice'
import { KioskPauseNotice } from '@/components/concierge/KioskPauseNotice'
import { describeQrOutcome } from '@/helpers/kioskQr'
import { useKioskQrRedeem, type KioskQrPhase } from '@/hooks/kiosk/useKioskQrRedeem'

interface KioskQrModeProps {
  /** Volver al inicio (cancelar, timeout o fin del resultado). */
  onExit: () => void
}

const STATUS_TEXT: Record<Exclude<KioskQrPhase, 'result'>, string> = {
  starting: 'Iniciando la cámara…',
  scanning: 'Buscando el código…',
  redeeming: 'Revisando el código…',
}

/**
 * Camino "Tengo un código QR" del kiosko: el visitante acerca el QR de su
 * visita a la cámara frontal y, si es válido, se abre la puerta. Sin agente
 * ni llamada: el canje es una sola consulta al backend (ver `useKioskQrRedeem`).
 *
 * Si no puede mostrar el QR, "No puedo mostrar mi código" cambia a escribir
 * los 8 caracteres en un teclado propio (ver `KioskCodeEntry`). Al cambiar de
 * pantalla la cámara se libera: cada una monta lo suyo.
 */
export function KioskQrMode({ onExit }: KioskQrModeProps) {
  const [mode, setMode] = useState<'camera' | 'typed'>('camera')

  return mode === 'typed' ? (
    <KioskCodeEntry onExit={onExit} onBackToCamera={() => setMode('camera')} />
  ) : (
    <KioskQrCamera onExit={onExit} onTypeCode={() => setMode('typed')} />
  )
}

interface KioskQrCameraProps {
  onExit: () => void
  onTypeCode: () => void
}

function KioskQrCamera({ onExit, onTypeCode }: KioskQrCameraProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const { phase, outcome, pausedSeconds } = useKioskQrRedeem({ containerRef, onExit })
  const isResult = phase === 'result' && outcome !== null

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col">
      {isResult && (
        <KioskNotice {...describeQrOutcome(outcome)} focusOnMount>
          <Button color="cyan" onClick={onExit} className="mt-10 min-h-16 w-full items-center! text-lg!">
            Volver al inicio
          </Button>
        </KioskNotice>
      )}

      {/* La cámara sigue montada tras el resultado (oculta) para que el contenedor no cambie bajo el escáner. */}
      <section aria-labelledby="kiosk-qr-title" hidden={isResult} className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-cyan-400/10 ring-1 ring-cyan-400/40">
            <QrCodeIcon aria-hidden="true" className="size-7 text-cyan-300" />
          </div>
          <h2
            id="kiosk-qr-title"
            className="mt-2 font-[Outfit,ui-sans-serif,system-ui,sans-serif] text-2xl font-semibold tracking-tight text-white"
          >
            Acerque su código QR
          </h2>
          <p className="mt-1 text-base/6 text-zinc-300">Muestre a la cámara el código que le enviaron.</p>
        </div>

        {/* Vista previa en espejo (cámara frontal): así se ajusta el teléfono como en un selfie. */}
        {/* La cámara toma el alto que sobra; es cuadrada y nunca más ancha que la pantalla. */}
        <div className="mt-3 flex min-h-0 flex-1 items-center justify-center">
          <div className="aspect-square h-full max-w-full overflow-hidden rounded-3xl bg-zinc-950 ring-2 ring-cyan-400/50 [&_video]:-scale-x-100 [&_video]:object-cover">
            <div ref={containerRef} className="size-full" />
          </div>
        </div>

        {pausedSeconds > 0 ? (
          <div className="mt-3 shrink-0">
            <KioskPauseNotice
              seconds={pausedSeconds}
              retry="probar de nuevo"
              meanwhile="La cámara sigue encendida. Mientras tanto puedes llamar a la casa."
            />
          </div>
        ) : (
          <p aria-live="polite" className="mt-3 min-h-6 shrink-0 text-center text-base font-medium text-cyan-200">
            {phase === 'result' ? '' : STATUS_TEXT[phase]}
          </p>
        )}

        <p className="shrink-0 text-center text-sm text-zinc-400">
          La cámara solo lee el código; no se guardan imágenes.
        </p>

        <Button outline onClick={onTypeCode} className="mt-3 min-h-14 w-full shrink-0 items-center! text-lg!">
          <PencilSquareIcon data-slot="icon" />
          No puedo mostrar mi código
        </Button>

        <Button plain onClick={onExit} className="mt-2 min-h-14 w-full shrink-0 items-center! text-lg!">
          <ArrowLeftIcon data-slot="icon" />
          Volver
        </Button>
      </section>
    </div>
  )
}
