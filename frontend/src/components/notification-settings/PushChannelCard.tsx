import { Link } from 'react-router-dom'
import { DevicePhoneMobileIcon } from '@heroicons/react/24/outline'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { PushActivationContent } from '@/components/pwa/PushActivationContent'
import { getActivationTitle } from '@/components/pwa/pushActivationTitle'
import { DEVICES_ROUTE } from '@/helpers/notificationSettingsRoutes'
import { sortDevices } from '@/helpers/pushDeviceDisplay'
import type { PushChannel } from '@/hooks/usePushChannel'

const CARD = 'rounded-[22px] border border-hairline bg-surface p-4 shadow-card lg:p-5'

/** "Este equipo" para el actual; el resto, con la etiqueta que le puso el servidor. */
function describeDevices(channel: PushChannel): string {
  return sortDevices(channel.devices)
    .map((device) => (device.current ? 'Este equipo' : device.label))
    .join(', ')
}

/**
 * Estado del canal "Con Vigilia cerrada" arriba de las preferencias: con equipos activos, un
 * resumen y el acceso a administrarlos; sin ninguno, cómo activarlo (en vez de interruptores
 * inútiles). Si el servidor tiene el canal apagado no se muestra nada.
 */
export function PushChannelCard({ channel }: { channel: PushChannel }) {
  if (channel.status === 'disabled') return null

  const count = channel.devices.length
  if (count > 0) {
    return (
      <section aria-label="Avisos con Vigilia cerrada" className={`${CARD} flex flex-col gap-4`}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
            <DevicePhoneMobileIcon aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-fg">
              {count === 1 ? 'Con Vigilia cerrada: activo en 1 equipo' : `Con Vigilia cerrada: activo en ${count} de tus equipos`}
            </p>
            <p className="truncate text-[13px] text-fg-muted">{describeDevices(channel)}</p>
          </div>
          <Link to={DEVICES_ROUTE} className={SECONDARY_BUTTON}>
            Administrar equipos
          </Link>
        </div>
        {channel.status === 'ready' || channel.activation.phase === 'done' ? (
          <div className="border-t border-hairline pt-4">
            <p className="mb-3 text-sm font-semibold text-fg">{getActivationTitle(channel)}</p>
            <PushActivationContent channel={channel} variant="card" />
          </div>
        ) : null}
      </section>
    )
  }

  return (
    <section aria-label="Avisos con Vigilia cerrada" className={`${CARD} flex flex-col gap-3`}>
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
          <DevicePhoneMobileIcon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold text-fg">{getActivationTitle(channel)}</h2>
          <div className="mt-2">
            <PushActivationContent channel={channel} variant="card" />
          </div>
        </div>
      </div>
    </section>
  )
}
