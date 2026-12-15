import { BellAlertIcon } from '@heroicons/react/24/outline'
import type { ReactNode } from 'react'
import { DeviceBlock, type DeviceBlockStatus } from '@/components/onboarding/device/DeviceBlock'
import { PushActivationContent } from '@/components/pwa/PushActivationContent'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { PushChannel } from '@/hooks/usePushChannel'

function statusOf(channel: PushChannel): DeviceBlockStatus {
  if (channel.activation.phase === 'done') return 'done'
  switch (channel.status) {
    case 'active':
      return 'done'
    case 'ready':
    case 'blocked':
    case 'ios-install':
      return 'pending'
    case 'disabled':
    case 'unsupported':
    case 'unavailable':
      return 'unavailable'
    case 'loading':
      return 'checking'
  }
}

interface NotificationsBlockProps {
  channel: PushChannel
  /** Solo el titular pide solicitudes a la administración, así que solo a él le llega esa respuesta. */
  isHouseholdHead?: boolean
}

/**
 * Bloque "Avisos". Reutiliza `PushActivationContent` (el mismo recorrido de la invitación y de "Dónde recibo
 * avisos"): activar, desbloquear en los ajustes y confirmar. Los equipos que no pueden (canal apagado, sin
 * soporte o sin respuesta del servidor) ven un texto neutro, sin error. En iPhone sin instalar remite al bloque
 * de instalación en vez de repetir la guía.
 */
export function NotificationsBlock({ channel, isHouseholdHead = false }: NotificationsBlockProps) {
  const status = statusOf(channel)
  const done = channel.activation.phase === 'done'

  let body: ReactNode
  if (!done && channel.status === 'ios-install') {
    body = (
      <p className="text-sm text-fg">
        En iPhone los avisos solo funcionan con Vigilia instalada. Instálala con los pasos de arriba, ábrela desde su icono y vuelve a este paso para activarlos.
      </p>
    )
  } else if (!done && (channel.status === 'disabled' || channel.status === 'unsupported' || channel.status === 'unavailable')) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-fg-muted">Los avisos no están disponibles en este equipo. Verás lo nuevo al abrir Vigilia.</p>
        {channel.status === 'unavailable' ? (
          <button type="button" className={SECONDARY_BUTTON} onClick={channel.retryConfig}>
            Volver a revisar
          </button>
        ) : null}
      </div>
    )
  } else {
    body = <PushActivationContent channel={channel} variant="card" />
  }

  return (
    <DeviceBlock
      icon={BellAlertIcon}
      title="Avisos"
      status={status}
      description={
        isHouseholdHead
          ? 'Te avisamos aunque tengas Vigilia cerrada: cuando llega una visita, cuando el conserje te llama y cuando la administración responde a una solicitud tuya.'
          : 'Te avisamos aunque tengas Vigilia cerrada: cuando llega una visita y cuando el conserje te llama.'
      }
    >
      {body}
    </DeviceBlock>
  )
}
