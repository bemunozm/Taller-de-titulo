import { useMemo, useRef, useState } from 'react'
import { ListFooter } from '@/components/household/panelParts'
import { groupByDay, isActionable, RETENTION_NOTE } from '@/helpers/notifications'
import type { NotificationListFilters } from '@/helpers/notificationsCache'
import { useFreshNotifications, useIsLive, useNotificationList } from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import type { NotificationItem } from '@/types/notifications'
import { NotificationRow } from './NotificationRow'
import {
  NewNotificationsButton,
  NotificationsEmpty,
  NotificationsLoadError,
  NotificationsNoResults,
  NotificationsSkeleton,
  OfflineBanner,
} from './NotificationStates'

interface NotificationListProps {
  filters: NotificationListFilters
  variant: 'panel' | 'page'
  /** Hay tarjetas en "Esperan tu respuesta": una lista vacía no dice "estás al día". */
  hasResponses: boolean
  /** Hay filtros puestos (cambia el texto de "sin resultados"). */
  isFiltered: boolean
  selectedId?: string | null
  onOpen: (item: NotificationItem) => void
  onClearFilters: () => void
}

/**
 * Lista de avisos agrupada por día, con sus estados (cargando, vacía, sin resultados, error, sin
 * conexión en vivo) y el botón "N avisos nuevos" que evita mover la lista cuando llega uno.
 */
export function NotificationList({
  filters,
  variant,
  hasResponses,
  isFiltered,
  selectedId = null,
  onOpen,
  onClearFilters,
}: NotificationListProps) {
  const list = useNotificationList(filters)
  const isLive = useIsLive()
  const now = useServerNow(30_000)
  const nowMs = now.getTime()
  const topRef = useRef<HTMLDivElement>(null)
  const [highlighted, setHighlighted] = useState<ReadonlySet<string>>(() => new Set())

  // Lo que pide respuesta y sigue vigente vive en "Esperan tu respuesta", no se repite en la lista.
  const visible = useMemo(() => list.items.filter((item) => !isActionable(item, nowMs)), [list.items, nowMs])
  const shownIds = useMemo(() => new Set(list.items.map((item) => item.id)), [list.items])
  const fresh = useFreshNotifications(shownIds, filters.topic)
  const groups = useMemo(() => groupByDay(visible, now, variant === 'page'), [visible, now, variant])

  const showFresh = () => {
    setHighlighted(new Set(fresh.ids))
    fresh.showThem()
    const top = topRef.current
    if (top && typeof top.scrollIntoView === 'function') top.scrollIntoView({ block: 'nearest' })
  }

  let body
  if (list.isLoading) {
    body = <NotificationsSkeleton />
  } else if (list.isError && list.items.length === 0) {
    body = <NotificationsLoadError onRetry={list.refetch} />
  } else if (visible.length === 0) {
    if (hasResponses && !isFiltered) body = null
    else if (isFiltered) body = <NotificationsNoResults onClear={onClearFilters} />
    else body = <NotificationsEmpty />
  } else {
    body = (
      <div className="flex flex-col gap-3">
        {groups.map((group) => (
          <section key={group.key} aria-labelledby={`day-${group.key}`} className="flex flex-col">
            <div className="flex items-baseline justify-between gap-3 px-3 pt-2 pb-1">
              <h3 id={`day-${group.key}`} className="text-[15px] font-semibold text-fg">
                {group.label}
              </h3>
              <span className="text-xs text-fg-muted">{group.items.length === 1 ? '1 aviso' : `${group.items.length} avisos`}</span>
            </div>
            <ul className="flex flex-col">
              {group.items.map((item) => (
                <li key={item.id} className="border-t border-hairline first:border-t-0">
                  <NotificationRow
                    item={item}
                    nowMs={nowMs}
                    variant={variant}
                    selected={item.id === selectedId}
                    highlighted={highlighted.has(item.id)}
                    onOpen={onOpen}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {variant === 'page' ? (
          <ListFooter
            shown={visible.length}
            total={list.total}
            hasMore={list.hasMore}
            isFetchingMore={list.isFetchingMore}
            onMore={list.loadMore}
            footnote={
              list.hasMore
                ? `Mostrando ${visible.length} de ${list.total} avisos. ${RETENTION_NOTE}`
                : `${RETENTION_NOTE} Los más antiguos se eliminan solos.`
            }
          />
        ) : list.hasMore ? (
          <div className="flex justify-center pb-1">
            <button
              type="button"
              disabled={list.isFetchingMore}
              onClick={list.loadMore}
              className="inline-flex min-h-11 items-center rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-fg disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2"
            >
              {list.isFetchingMore ? 'Cargando…' : 'Ver más'}
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {isLive ? null : <OfflineBanner onRetry={list.refetch} />}
      <div ref={topRef} />
      <NewNotificationsButton count={fresh.count} onClick={showFresh} />
      {body}
    </div>
  )
}
