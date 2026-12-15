import { ArrowPathIcon, BellAlertIcon, ComputerDesktopIcon, DevicePhoneMobileIcon, ExclamationCircleIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import { NotificationSettingsHeader } from '@/components/notification-settings/NotificationSettingsHeader'
import { InstallVigiliaCard } from '@/components/pwa/InstallVigiliaCard'
import { PushActivationContent } from '@/components/pwa/PushActivationContent'
import { getActivationTitle } from '@/components/pwa/pushActivationTitle'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { describeLastActivity, isPhoneLabel, isStaleDevice, sortDevices } from '@/helpers/pushDeviceDisplay'
import { usePushChannel, type PushChannel } from '@/hooks/usePushChannel'
import { usePushDeviceActions, type TestFeedback } from '@/hooks/usePushDeviceActions'
import type { PushDevice } from '@/types/notificationSettings'

const CARD = 'rounded-[22px] border border-hairline bg-surface shadow-card'

interface DeviceRowProps {
  device: PushDevice
  feedback: TestFeedback | null
  removing: boolean
  onTest: (device: PushDevice) => void
  onRemove: (device: PushDevice) => void
}

function DeviceRow({ device, feedback, removing, onTest, onRemove }: DeviceRowProps) {
  const Icon = isPhoneLabel(device.label) ? DevicePhoneMobileIcon : ComputerDesktopIcon
  const stale = isStaleDevice(device)
  const sending = feedback?.status === 'sending'
  const name = device.current ? 'este equipo' : device.label

  return (
    <li className={device.current ? 'bg-selected' : undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 lg:px-5">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 ring-1 ring-hairline ring-inset">
          <Icon aria-hidden="true" className="size-5 text-fg-muted" />
        </span>
        <div className="min-w-0 flex-1 basis-48">
          <p className="flex flex-wrap items-center gap-x-2 text-[15px] font-semibold text-fg">
            {device.current ? 'Este equipo' : device.label}
            {device.current ? (
              <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-semibold text-success ring-1 ring-border ring-inset">
                Avisos activados
              </span>
            ) : null}
          </p>
          <p className="text-[13px] text-fg-muted">
            {device.current ? `${device.label} · ` : ''}
            {describeLastActivity(device)}
          </p>
          {stale ? (
            <p className="text-[13px] font-medium text-warning">
              Puede que ya no reciba avisos. Si no vuelve a abrir Vigilia, se quitará solo.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={sending}
            aria-label={`Enviar aviso de prueba a ${name}`}
            onClick={() => onTest(device)}
          >
            <BellAlertIcon aria-hidden="true" className="size-[18px]" />
            {sending ? 'Enviando…' : 'Enviar aviso de prueba'}
          </button>
          <ConfirmInlineButton
            confirmLabel="Confirmar: quitar"
            armedTone="warning"
            busy={removing}
            busyLabel="Quitando…"
            onConfirm={() => onRemove(device)}
          >
            {device.current ? 'Quitar este equipo' : 'Quitar'}
          </ConfirmInlineButton>
        </div>
      </div>
      {feedback && feedback.status !== 'sending' ? (
        <p
          role={feedback.status === 'error' ? 'alert' : 'status'}
          className={`px-4 pb-3 text-[13px] lg:px-5 ${feedback.status === 'error' ? 'font-medium text-danger' : 'text-fg-muted'}`}
        >
          {feedback.message}
        </p>
      ) : null}
    </li>
  )
}

function ThisDeviceActivation({ channel }: { channel: PushChannel }) {
  // En iPhone sin instalar la guía ya está más abajo (InstallVigiliaCard): no se repite.
  if (channel.status === 'disabled' || channel.status === 'active' || channel.status === 'ios-install') return null
  return (
    <section aria-labelledby="this-device-title" className={`${CARD} flex flex-col gap-3 p-4 lg:p-5`}>
      <h2 id="this-device-title" className="text-[15px] font-semibold text-fg">
        {getActivationTitle(channel)}
      </h2>
      <PushActivationContent channel={channel} variant="card" />
    </section>
  )
}

/** "Dónde recibo avisos": los equipos que reciben avisos con Vigilia cerrada, con prueba y baja de cada uno. */
export function NotificationDevicesView() {
  const channel = usePushChannel()
  const actions = usePushDeviceActions()
  const devices = sortDevices(channel.devices)
  const channelOff = channel.status === 'disabled'

  return (
    <div className="flex max-w-3xl flex-col gap-5 lg:gap-6">
      <NotificationSettingsHeader
        title="Dónde recibo avisos"
        crumb="Dónde recibo avisos"
        subtitle="Los equipos donde Vigilia te avisa aunque la tengas cerrada."
      />

      {channelOff ? (
        <StateBox
          icon={InformationCircleIcon}
          title="Los avisos con Vigilia cerrada no están disponibles por ahora"
          description="Seguirás viendo tus avisos dentro de Vigilia."
        />
      ) : null}

      {channel.status === 'loading' ? (
        <div role="status" aria-busy="true">
          <span className="sr-only">Cargando tus equipos</span>
          <div aria-hidden="true" className="h-40 animate-pulse rounded-[22px] bg-surface-2 motion-reduce:animate-none" />
        </div>
      ) : null}

      {channel.status === 'unavailable' ? (
        <StateBox
          icon={ExclamationCircleIcon}
          iconClassName="text-danger"
          title="No pudimos revisar tus equipos"
          description="Revisa tu conexión e inténtalo de nuevo."
          role="alert"
          action={
            <button type="button" className={SECONDARY_BUTTON} onClick={channel.retryConfig}>
              <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
              Reintentar
            </button>
          }
        />
      ) : null}

      {!channelOff && channel.status !== 'loading' && channel.status !== 'unavailable' ? (
        <>
          <ThisDeviceActivation channel={channel} />

          {channel.devicesStatus === 'error' ? (
            <StateBox
              icon={ExclamationCircleIcon}
              iconClassName="text-danger"
              title="No pudimos cargar tus equipos"
              description="Revisa tu conexión e inténtalo de nuevo."
              role="alert"
              action={
                <button type="button" className={SECONDARY_BUTTON} onClick={() => void channel.recheck()}>
                  <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
                  Reintentar
                </button>
              }
            />
          ) : devices.length > 0 ? (
            <section aria-label="Equipos con avisos activados" className={`${CARD} overflow-hidden`}>
              <ul className="divide-y divide-hairline">
                {devices.map((device) => (
                  <DeviceRow
                    key={device.id}
                    device={device}
                    feedback={actions.testFeedback?.deviceId === device.id ? actions.testFeedback : null}
                    removing={actions.removingId === device.id}
                    onTest={actions.sendTest}
                    onRemove={actions.remove}
                  />
                ))}
              </ul>
            </section>
          ) : channel.devicesStatus === 'success' && channel.status !== 'ios-install' ? (
            <p className="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-fg-muted">
              Todavía no tienes equipos con avisos activados.
            </p>
          ) : null}

          {actions.removeError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {actions.removeError}
            </p>
          ) : null}

          <p className="flex items-start gap-2.5 rounded-2xl bg-surface-2 px-4 py-3 text-[13px] leading-snug text-fg-muted">
            <InformationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            Los avisos pueden demorar si el teléfono está en ahorro de batería. Lo urgente también aparece dentro de
            Vigilia.
          </p>

          <section aria-labelledby="other-device-title" className={`${CARD} p-4 lg:p-5`}>
            <h2 id="other-device-title" className="text-[15px] font-semibold text-fg">
              ¿Quieres recibir avisos en otro equipo?
            </h2>
            <p className="text-sm text-fg-muted">Abre Vigilia en él y toca “Activar avisos”.</p>
          </section>
        </>
      ) : null}

      <InstallVigiliaCard />
    </div>
  )
}
