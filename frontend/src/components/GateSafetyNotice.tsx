import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import type { GateSafetyStatus } from '@/api/GateSafetyAPI'
import { useGateSafetyStatus } from '@/hooks/useGateSafetyStatus'

export const GATE_OCCUPIED_TITLE = 'Hay una persona en la puerta peatonal'
export const GATE_OCCUPIED_DETAIL = 'El portón se mueve hacia esa puerta. Espera a que se aparte antes de abrir.'
export const GATE_NO_SIGNAL_TITLE = 'Sin señal de la cámara de la puerta peatonal'
export const GATE_NO_SIGNAL_DETAIL = 'No se puede confirmar que la puerta esté despejada.'

const COPY: Partial<Record<GateSafetyStatus, { title: string; detail: string }>> = {
  occupied: { title: GATE_OCCUPIED_TITLE, detail: GATE_OCCUPIED_DETAIL },
  'no-signal': { title: GATE_NO_SIGNAL_TITLE, detail: GATE_NO_SIGNAL_DETAIL },
}

/** Aviso de la puerta peatonal. Con el área despejada o sin zona configurada no muestra nada. */
export function GateSafetyNotice({ status }: { status: GateSafetyStatus }) {
  const copy = COPY[status]
  if (!copy) return null
  return (
    <div
      role={status === 'occupied' ? 'alert' : 'status'}
      className="flex items-start gap-2.5 rounded-xl bg-warning/16 px-3 py-2.5 text-warning"
    >
      <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{copy.title}</p>
        <p className="mt-0.5 text-sm font-normal text-fg">{copy.detail}</p>
      </div>
    </div>
  )
}

/** El aviso con su consulta: solo pregunta mientras `enabled` y la pestaña está visible. */
export function GateSafetyStatusNotice({ enabled }: { enabled: boolean }) {
  const status = useGateSafetyStatus({ enabled })
  return <GateSafetyNotice status={status} />
}
