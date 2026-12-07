import { LockOpenIcon } from '@heroicons/react/24/outline'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/traceability/traceButtons'

/** Qué se está respondiendo: aprobar y abrir, aprobar sin abrir, o rechazar. */
export type PendingResponseAction = 'open' | 'approve-only' | 'deny'

export const APPROVE_ONLY_HELP = '"Aprobar sin abrir" deja el paso como permitido, pero no mueve el portón.'

// Las dos acciones secundarias van lado a lado: a 320 px el texto debe poder pasar a dos líneas
// en vez de desbordar, así que se permite el salto y se achica el relleno horizontal.
const SECONDARY_HALF = `${SECONDARY_BUTTON.replace('whitespace-nowrap', 'whitespace-normal').replace('px-4', 'px-3')} w-full text-center leading-tight`

interface PendingResponseButtonsProps {
  /** Acción en curso (`null` si ninguna): su botón cambia de texto y los tres se bloquean. */
  pending: PendingResponseAction | null
  /** Bloqueo adicional (ya respondida, sin sesión activa...). */
  disabled?: boolean
  onOpen: () => void
  onApproveOnly: () => void
  onDeny: () => void
}

/**
 * Las tres respuestas a un vehículo por aprobar. Jerarquía: "Dejar entrar" (principal, a todo el
 * ancho) arriba; "Aprobar sin abrir" y "Rechazar" (secundarias) lado a lado debajo.
 */
export function PendingResponseButtons({ pending, disabled = false, onOpen, onApproveOnly, onDeny }: PendingResponseButtonsProps) {
  const locked = disabled || pending !== null
  return (
    <div className="flex flex-col gap-2.5">
      <button type="button" className={`${PRIMARY_BUTTON} w-full`} disabled={locked} onClick={onOpen}>
        <LockOpenIcon aria-hidden="true" className="size-5 shrink-0" />
        {pending === 'open' ? 'Abriendo…' : 'Dejar entrar'}
      </button>
      <div className="grid grid-cols-2 gap-2.5">
        <button type="button" className={SECONDARY_HALF} disabled={locked} onClick={onApproveOnly}>
          {pending === 'approve-only' ? 'Aprobando…' : 'Aprobar sin abrir'}
        </button>
        <button type="button" className={SECONDARY_HALF} disabled={locked} onClick={onDeny}>
          {pending === 'deny' ? 'Rechazando…' : 'Rechazar'}
        </button>
      </div>
      <p className="text-xs text-fg-muted">{APPROVE_ONLY_HELP}</p>
    </div>
  )
}
