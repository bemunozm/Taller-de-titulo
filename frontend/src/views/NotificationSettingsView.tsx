import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { BellIcon, ChevronRightIcon, DevicePhoneMobileIcon, ExclamationCircleIcon, LockClosedIcon, MoonIcon } from '@heroicons/react/24/outline'
import { DoNotDisturbPanel } from '@/components/notification-settings/DoNotDisturbPanel'
import { NotificationSettingsHeader } from '@/components/notification-settings/NotificationSettingsHeader'
import {
  PREFERENCE_GRID_IN_APP_ONLY,
  PREFERENCE_GRID_WITH_PUSH,
  PreferenceTopicCard,
} from '@/components/notification-settings/PreferenceTopicCard'
import { PushChannelCard } from '@/components/notification-settings/PushChannelCard'
import { SaveError, SaveStatus } from '@/components/notification-settings/SaveIndicator'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { groupEventsByTopic, summarizeDoNotDisturb } from '@/helpers/notificationPreferenceView'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNotificationPreferences, type PreferenceChannel } from '@/hooks/useNotificationPreferences'
import { usePushChannel } from '@/hooks/usePushChannel'

const CHANNEL_OPTIONS = [
  { value: 'inApp' as const, label: 'Dentro de Vigilia', icon: BellIcon },
  { value: 'push' as const, label: 'Con la app cerrada', icon: DevicePhoneMobileIcon },
]

function PreferencesSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-5">
      <span className="sr-only">Cargando tus preferencias de avisos</span>
      {[0, 1, 2].map((slot) => (
        <div key={slot} aria-hidden="true" className="h-40 animate-pulse rounded-[22px] bg-surface-2 motion-reduce:animate-none" />
      ))}
    </div>
  )
}

/** "Qué me avisan": los avisos que le corresponden a la persona, un interruptor por canal, y "No molestar". */
export function NotificationSettingsView() {
  const isDesktop = useIsDesktop()
  const { query, preferences, saveState, setChannel, setDoNotDisturb } = useNotificationPreferences()
  const channel = usePushChannel()
  const [mobileChannel, setMobileChannel] = useState<PreferenceChannel>('inApp')
  const [dndOpen, setDndOpen] = useState(false)

  const groups = useMemo(() => (preferences ? groupEventsByTopic(preferences) : []), [preferences])

  // Con el canal apagado en el servidor (o sin saber aún) no se ofrece nada de "con la app cerrada".
  const pushOffered = !['disabled', 'loading', 'unavailable'].includes(channel.status)
  // Solo hay interruptores útiles si algún equipo recibe avisos con la app cerrada.
  const showPush = pushOffered && channel.devices.length > 0
  // Celular: un canal a la vez, el elegido arriba. Escritorio: los dos en columnas.
  const activeChannel: PreferenceChannel = !isDesktop && pushOffered ? mobileChannel : 'inApp'
  const pushTabWithoutDevices = !isDesktop && activeChannel === 'push' && !showPush

  return (
    <div className="flex flex-col gap-5 lg:gap-6">
      <NotificationSettingsHeader
        title="Qué me avisan"
        crumb="Qué me avisan"
        subtitle="Elige qué avisos recibes y por dónde llegan."
        aside={<SaveStatus state={saveState} />}
      />
      <SaveError state={saveState} />

      {query.isPending ? <PreferencesSkeleton /> : null}

      {query.isError ? (
        <StateBox
          icon={ExclamationCircleIcon}
          iconClassName="text-danger"
          title="No pudimos cargar tus preferencias"
          description="Revisa tu conexión e inténtalo de nuevo."
          role="alert"
          action={
            <button type="button" className={SECONDARY_BUTTON} onClick={query.refetch}>
              Reintentar
            </button>
          }
        />
      ) : null}

      {preferences ? (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-6">
          <div className="flex flex-col gap-5">
            {isDesktop || activeChannel === 'push' ? <PushChannelCard channel={channel} /> : null}

            {!isDesktop && pushOffered ? (
              <SegmentedControl
                aria-label="Canal de los avisos"
                options={CHANNEL_OPTIONS}
                value={mobileChannel}
                onChange={setMobileChannel}
                className="w-full [&>button]:flex-1"
              />
            ) : null}

            {groups.length === 0 ? (
              <StateBox
                icon={BellIcon}
                title="No hay avisos para configurar"
                description="Tu cuenta no recibe avisos por ahora."
              />
            ) : pushTabWithoutDevices ? (
              <p className="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-fg-muted">
                Activa los avisos con Vigilia cerrada en este equipo para elegir cuáles te llegan.
              </p>
            ) : (
              <>
                {isDesktop && pushOffered ? (
                  <div
                    aria-hidden="true"
                    className={clsx(
                      'grid items-center gap-x-3 px-5 text-xs font-semibold tracking-wider text-fg-muted uppercase',
                      showPush ? PREFERENCE_GRID_WITH_PUSH : PREFERENCE_GRID_IN_APP_ONLY,
                    )}
                  >
                    <span />
                    <span className="flex items-center gap-1.5">
                      <BellIcon className="size-3.5" />
                      Dentro de Vigilia
                    </span>
                    {showPush ? (
                      <span className="flex items-center gap-1.5">
                        <DevicePhoneMobileIcon className="size-3.5" />
                        Con Vigilia cerrada
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {groups.map((group) => (
                  <PreferenceTopicCard
                    key={group.id}
                    group={group}
                    isDesktop={isDesktop}
                    showPush={showPush && (isDesktop || activeChannel === 'push')}
                    mobileChannel={activeChannel}
                    onChange={setChannel}
                  />
                ))}

                <p className="flex items-start gap-2.5 rounded-2xl bg-surface-2 px-4 py-3 text-[13px] leading-snug text-fg-muted">
                  <LockClosedIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  Los avisos con candado se muestran siempre dentro de Vigilia: son los que piden una respuesta y las
                  alertas de seguridad. Si pudieran apagarse, se podría perder una decisión o un peligro.
                </p>
              </>
            )}
          </div>

          {isDesktop ? (
            <aside
              aria-label="No molestar"
              className="rounded-[22px] border border-pass-border bg-pass p-5 text-white shadow-card lg:sticky lg:top-24"
            >
              <DoNotDisturbPanel settings={preferences.doNotDisturb} onChange={setDoNotDisturb} variant="card" />
            </aside>
          ) : null}
        </div>
      ) : null}

      {preferences && !isDesktop ? (
        <>
          {/* Sobre la barra inferior del celular (76 px más la zona segura). */}
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => setDndOpen(true)}
            className="sticky bottom-[calc(76px+env(safe-area-inset-bottom)+0.75rem)] z-30 flex min-h-14 items-center gap-3 rounded-2xl bg-pass px-4 text-left text-white shadow-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <MoonIcon aria-hidden="true" className="size-6 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">No molestar</span>
              <span className="block truncate text-[13px] text-white/75">{summarizeDoNotDisturb(preferences.doNotDisturb)}</span>
            </span>
            <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-white/75" />
          </button>

          <BottomSheet open={dndOpen} onClose={() => setDndOpen(false)} size="md">
            <BottomSheetHeader title="No molestar" hideTitle showClose={false} />
            <BottomSheetBody>
              <DoNotDisturbPanel settings={preferences.doNotDisturb} onChange={setDoNotDisturb} variant="sheet" />
            </BottomSheetBody>
            <BottomSheetFooter>
              <div className="px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <button type="button" onClick={() => setDndOpen(false)} className={`${SECONDARY_BUTTON} w-full`}>
                  Listo
                </button>
              </div>
            </BottomSheetFooter>
          </BottomSheet>
        </>
      ) : null}
    </div>
  )
}
