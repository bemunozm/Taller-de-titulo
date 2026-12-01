import { useEffect, useState } from 'react'
import { HomeIcon, PhoneXMarkIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { KIOSK_END_CALL_CONFIRM_MS } from '@/helpers/kioskTimings'

interface CallTopBarProps {
  /** Casa marcada (o su código exacto, p. ej. "A-303"). */
  house: string | null
  /** Hay una llamada viva: terminarla exige confirmación en dos pasos. */
  isConnected: boolean
  /** La llamada ya terminó: el botón pasa a "Volver al inicio". */
  callEnded: boolean
  /** Confirmado: cuelga la llamada. */
  onHangUp: () => void
  /** Sin llamada viva: vuelve al teclado (cambiar de casa o volver al inicio). */
  onLeave: () => void
}

/**
 * Barra superior de la vista de llamada, con una altura fija para que la
 * confirmación no mueva nada. El control para terminar la llamada vive arriba,
 * lejos de la tecla "Llamar" del teclado (abajo a la derecha), y cuelga solo
 * tras un segundo toque: un toque suelto o un doble toque al marcar no cortan
 * la llamada. En la confirmación, "Sí, terminar" queda lejos del borde donde
 * estaba el primer botón y "Seguir" justo debajo del dedo.
 */
export function CallTopBar({ house, isConnected, callEnded, onHangUp, onLeave }: CallTopBarProps) {
  const [isConfirming, setIsConfirming] = useState(false)

  // Sin confirmar a tiempo, el botón vuelve solo a su estado normal.
  useEffect(() => {
    if (!isConfirming) {
      return
    }
    const timer = setTimeout(() => setIsConfirming(false), KIOSK_END_CALL_CONFIRM_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [isConfirming])

  // La llamada se cerró por otro lado (colgó el backend, se cortó): no queda nada que confirmar.
  const showConfirm = isConfirming && isConnected

  if (showConfirm) {
    return (
      <div
        role="group"
        aria-label="Confirmar fin de la llamada"
        className="flex h-14 shrink-0 items-center gap-2 rounded-2xl border border-red-500/40 bg-red-950/40 px-3"
      >
        <p className="min-w-0 flex-1 text-sm/5 font-semibold text-white">¿Terminar la llamada?</p>
        <Button
          color="red"
          onClick={() => {
            setIsConfirming(false)
            onHangUp()
          }}
          className="min-h-12 shrink-0 items-center!"
        >
          Sí, terminar
        </Button>
        <Button
          color="zinc"
          onClick={() => setIsConfirming(false)}
          className="min-h-12 shrink-0 items-center!"
        >
          Seguir
        </Button>
      </div>
    )
  }

  return (
    <div className="flex h-14 shrink-0 items-center justify-between gap-3">
      <p className="flex min-w-0 items-center gap-2 text-lg font-semibold text-white">
        <HomeIcon aria-hidden="true" className="size-6 shrink-0 text-cyan-300" />
        <span className="truncate">{house ? `Casa ${house}` : 'Llamada'}</span>
      </p>

      {isConnected ? (
        <Button outline onClick={() => setIsConfirming(true)} className="min-h-12 shrink-0 items-center!">
          <PhoneXMarkIcon data-slot="icon" />
          Terminar llamada
        </Button>
      ) : (
        <Button color="zinc" onClick={onLeave} className="min-h-12 shrink-0 items-center!">
          {callEnded ? 'Volver al inicio' : 'Cambiar Casa'}
        </Button>
      )}
    </div>
  )
}
