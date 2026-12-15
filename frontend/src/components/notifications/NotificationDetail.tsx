import { Link } from 'react-router-dom'
import { ArrowRightEndOnRectangleIcon, Cog6ToothIcon, TrashIcon } from '@heroicons/react/24/outline'
import { DetailPanelFrame, type PanelActionsLayout } from '@/components/household/DetailPanelFrame'
import {
  ACCENT_LINK,
  BRAND_LINK_BUTTON,
  DANGER_ACTION,
  Fact,
  FactGrid,
  PanelActions,
  SECTION_TITLE,
} from '@/components/household/panelParts'
import {
  describeAlsoReceived,
  describeSettled,
  destinationLabel,
  detailFacts,
  formatItemMoment,
  isActionable,
  NOTIFICATION_SETTINGS_PATH,
  notificationDestination,
  responseKind,
  TOPIC_LABELS,
} from '@/helpers/notifications'
import { useNotificationDetail } from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import type { NotificationItem } from '@/types/notifications'
import { NotificationIcon } from './NotificationIcon'
import { ResponseCard, RESPONSE_SURFACE } from './ResponseCard'

interface NotificationDetailProps {
  item: NotificationItem
  onClose: () => void
  /** Elimina el aviso (la vista muestra "Deshacer"). */
  onDelete: (item: NotificationItem) => void
  /** Ya se había abierto antes de montar la página: el foco no salta al panel. */
  autoFocus?: boolean
}

/**
 * Detalle de un aviso: qué pasó, cuándo, a cuántas personas les llegó, el botón al destino y
 * "Eliminar aviso". Si todavía pide respuesta, arriba va la tarjeta para responder.
 */
export function NotificationDetail({ item, onClose, onDelete, autoFocus }: NotificationDetailProps) {
  const now = useServerNow(1000)
  const detail = useNotificationDetail(item.id)
  const current = detail.data ?? item
  const nowMs = now.getTime()
  const destination = notificationDestination(current)
  const actionable = isActionable(current, nowMs)
  const kind = responseKind(current)
  const facts = detailFacts(current, now)
  const settled = actionable ? null : describeSettled(current, nowMs)
  const alsoReceived = detail.data?.alsoReceivedBy

  const renderActions = (layout: PanelActionsLayout) => (
    <PanelActions
      layout={layout}
      start={
        actionable ? undefined : (
          <button
            type="button"
            className={layout === 'bar' ? `${DANGER_ACTION} min-w-11` : DANGER_ACTION}
            onClick={() => onDelete(current)}
            aria-label={layout === 'bar' ? 'Eliminar aviso' : undefined}
          >
            <TrashIcon aria-hidden="true" className="size-[18px]" />
            {layout === 'bar' ? null : 'Eliminar aviso'}
          </button>
        )
      }
    >
      {destination ? (
        <Link to={destination} className={`${BRAND_LINK_BUTTON} ${layout === 'bar' ? 'flex-1' : ''}`}>
          <ArrowRightEndOnRectangleIcon aria-hidden="true" className="size-[18px]" />
          {destinationLabel(destination)}
        </Link>
      ) : null}
    </PanelActions>
  )

  return (
    <DetailPanelFrame
      label="Detalle del aviso"
      recordKey={item.id}
      onClose={onClose}
      autoFocus={autoFocus}
      heading={
        <div className="flex items-start gap-3">
          <NotificationIcon item={current} className="size-12" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h2 className="text-lg leading-snug font-semibold text-fg">{current.title}</h2>
            <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              {formatItemMoment(current, now)}
              <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-semibold">{TOPIC_LABELS[current.topic]}</span>
            </p>
          </div>
        </div>
      }
      renderActions={renderActions}
    >
      {actionable || kind === 'guardian' ? (
        <div className={`${RESPONSE_SURFACE} p-2.5`}>
          <ResponseCard item={current} layout="card" />
        </div>
      ) : null}
      {settled ? (
        <p role="status" className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm font-semibold text-fg">
          {settled.text}
        </p>
      ) : null}

      <section aria-labelledby={`what-${current.id}`} className="flex flex-col gap-1.5">
        <h3 id={`what-${current.id}`} className={SECTION_TITLE}>
          Qué pasó
        </h3>
        <p className="text-[15px] leading-relaxed text-fg">{current.message || current.title}</p>
      </section>

      {facts.length > 0 ? (
        <FactGrid>
          {facts.map((fact) => (
            <Fact key={fact.label} label={fact.label}>
              {fact.value}
            </Fact>
          ))}
        </FactGrid>
      ) : null}

      {alsoReceived ? (
        <section aria-labelledby={`who-${current.id}`} className="flex flex-col gap-1.5">
          <h3 id={`who-${current.id}`} className={SECTION_TITLE}>
            A quién le llegó
          </h3>
          <p className="text-sm text-fg">{describeAlsoReceived(alsoReceived.count)}</p>
          {alsoReceived.people && alsoReceived.people.length > 0 ? (
            <p className="text-sm text-fg-muted">{alsoReceived.people.map((person) => person.name).join(', ')}</p>
          ) : null}
        </section>
      ) : null}

      <Link to={NOTIFICATION_SETTINGS_PATH} className={`${ACCENT_LINK} gap-1.5 self-start`}>
        <Cog6ToothIcon aria-hidden="true" className="size-4" />
        Cambiar qué me avisan de {TOPIC_LABELS[current.topic]}
      </Link>
    </DetailPanelFrame>
  )
}
