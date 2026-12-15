import type { Ref } from 'react'
import { ExclamationTriangleIcon, LockOpenIcon } from '@heroicons/react/24/outline'

/** El servidor confirma que la orden llegó a un módulo, no que el portón ya se abrió. */
export const GATE_OPENING_MESSAGE = 'Orden enviada al portón'
export const GATE_NOT_RESPONDING_MESSAGE = 'Aprobado, pero el portón no respondió. Ábrelo con el botón Abrir.'

interface GateOutcomeNoticeProps {
  /** `true` si algún módulo recibió la orden de abrir; `false` si ninguno respondió. */
  opened: boolean
  /** Permite llevar el foco al aviso cuando los botones desaparecen. */
  noticeRef?: Ref<HTMLParagraphElement>
}

/**
 * Resultado de abrir el portón al aprobar un vehículo. El aviso de que no respondió
 * es una alerta que se queda a la vista: no desaparece sola como un toast.
 */
export function GateOutcomeNotice({ opened, noticeRef }: GateOutcomeNoticeProps) {
  if (opened) {
    return (
      <p
        ref={noticeRef}
        tabIndex={-1}
        role="status"
        className="flex items-center gap-2 rounded-xl bg-success/14 px-3 py-2.5 text-sm font-semibold text-success focus:outline-none"
      >
        <LockOpenIcon aria-hidden="true" className="size-5 shrink-0" />
        {GATE_OPENING_MESSAGE}
      </p>
    )
  }
  return (
    <p
      ref={noticeRef}
      tabIndex={-1}
      role="alert"
      className="flex items-start gap-2 rounded-xl bg-warning/16 px-3 py-2.5 text-sm font-semibold text-warning focus:outline-none"
    >
      <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      {GATE_NOT_RESPONDING_MESSAGE}
    </p>
  )
}
