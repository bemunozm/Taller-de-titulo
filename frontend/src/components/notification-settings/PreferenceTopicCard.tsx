import clsx from 'clsx'
import type { ComponentType, SVGProps } from 'react'
import {
  InformationCircleIcon,
  ShieldCheckIcon,
  TruckIcon,
  UserCircleIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline'
import { inAppStateLabel, pushStateLabel, TOPIC_DESCRIPTIONS, type TopicGroup } from '@/helpers/notificationPreferenceView'
import type { PreferenceChannel } from '@/hooks/useNotificationPreferences'
import type { NotificationPreferenceEvent } from '@/types/notificationSettings'
import { PreferenceSwitch } from './PreferenceSwitch'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const TOPIC_ICONS: Readonly<Record<string, Icon>> = {
  visits: UserGroupIcon,
  'vehicles-gate': TruckIcon,
  security: ShieldCheckIcon,
  account: UserCircleIcon,
  system: InformationCircleIcon,
}

/** Columnas de escritorio: el aviso y, a la derecha, uno o dos canales de ancho fijo. */
export const PREFERENCE_GRID_WITH_PUSH = 'lg:grid-cols-[minmax(0,1fr)_152px_152px]'
export const PREFERENCE_GRID_IN_APP_ONLY = 'lg:grid-cols-[minmax(0,1fr)_152px]'

interface PreferenceTopicCardProps {
  group: TopicGroup
  /** Escritorio: dos columnas. Celular: un solo canal a la vez (el elegido arriba). */
  isDesktop: boolean
  /** Hay equipos con avisos con la app cerrada: solo entonces se ofrece ese canal. */
  showPush: boolean
  mobileChannel: PreferenceChannel
  onChange: (eventKey: string, channel: PreferenceChannel, value: boolean) => void
}

/** Un tema como tarjeta, con sus avisos y un interruptor por canal. */
export function PreferenceTopicCard({ group, isDesktop, showPush, mobileChannel, onChange }: PreferenceTopicCardProps) {
  const Icon = TOPIC_ICONS[group.id] ?? InformationCircleIcon
  const headingId = `preferences-topic-${group.id}`
  const description = TOPIC_DESCRIPTIONS[group.id]
  const gridClass = clsx(
    'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3',
    showPush ? PREFERENCE_GRID_WITH_PUSH : PREFERENCE_GRID_IN_APP_ONLY,
  )

  return (
    <section aria-labelledby={headingId} className="overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card">
      <header className="flex items-center gap-3 px-4 py-3.5 lg:px-5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 ring-1 ring-hairline ring-inset">
          <Icon aria-hidden="true" className="size-[18px] text-fg-muted" />
        </span>
        <div className="min-w-0">
          <h2 id={headingId} className="text-[15px] font-semibold text-fg">
            {group.label}
          </h2>
          {description ? <p className="text-[13px] text-fg-muted">{description}</p> : null}
        </div>
      </header>
      <ul className="divide-y divide-hairline border-t border-hairline">
        {group.events.map((event) => (
          <li key={event.key} className={clsx(gridClass, 'px-4 py-1.5 lg:px-5')}>
            <div className="min-w-0 py-1.5">
              <p className="text-[15px] font-medium text-fg">{event.label}</p>
              {event.description ? <p className="text-[13px] leading-snug text-fg-muted">{event.description}</p> : null}
            </div>
            {isDesktop || mobileChannel === 'inApp' ? (
              <InAppCell event={event} showText={isDesktop} onChange={onChange} />
            ) : null}
            {showPush && (isDesktop || mobileChannel === 'push') ? (
              <PushCell event={event} showText={isDesktop} onChange={onChange} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

interface CellProps {
  event: NotificationPreferenceEvent
  /** Escritorio: el estado va escrito al lado ("Activado"); en celular solo si es "Siempre" o "No se envía". */
  showText: boolean
  onChange: (eventKey: string, channel: PreferenceChannel, value: boolean) => void
}

function InAppCell({ event, showText, onChange }: CellProps) {
  const textId = `${event.key}-in-app-state`
  const text = inAppStateLabel(event)
  const visible = showText || event.inApp.locked
  return (
    <div className="flex items-center justify-end gap-2 lg:justify-start">
      <PreferenceSwitch
        checked={event.inApp.value}
        locked={event.inApp.locked}
        onChange={(next) => onChange(event.key, 'inApp', next)}
        label={`${event.label}, dentro de Vigilia`}
        describedBy={visible ? textId : undefined}
      />
      {visible ? (
        <span id={textId} className="min-w-[4.25rem] text-[13px] font-medium text-fg-muted">
          {text}
        </span>
      ) : null}
    </div>
  )
}

function PushCell({ event, showText, onChange }: CellProps) {
  const textId = `${event.key}-push-state`
  if (!event.push.available) {
    return (
      <div className="flex items-center justify-end lg:justify-start">
        <span id={textId} className="text-[13px] text-fg-muted">
          {pushStateLabel(event)}
        </span>
      </div>
    )
  }
  return (
    <div className="flex items-center justify-end gap-2 lg:justify-start">
      <PreferenceSwitch
        checked={event.push.value}
        onChange={(next) => onChange(event.key, 'push', next)}
        label={`${event.label}, con Vigilia cerrada`}
        describedBy={showText ? textId : undefined}
      />
      {showText ? (
        <span id={textId} className="min-w-[4.25rem] text-[13px] font-medium text-fg-muted">
          {pushStateLabel(event)}
        </span>
      ) : null}
    </div>
  )
}
