import { useCallback, useEffect, useMemo, useState } from 'react'
import * as Headless from '@headlessui/react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { CheckIcon, Cog6ToothIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { SHEET_CLOSE_BUTTON_CLASS } from '@/components/ui/sheetStyles'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { ACCENT_LINK } from '@/components/household/panelParts'
import {
  describeUnread,
  NOTIFICATION_SETTINGS_PATH,
  notificationDestination,
  type NotificationFilter,
} from '@/helpers/notifications'
import { dropSettledResponses, type NotificationListFilters } from '@/helpers/notificationsCache'
import { useAuth } from '@/hooks/useAuth'
import {
  useNotificationActions,
  useNotificationSummary,
  usePendingResponses,
} from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import { serverNowMs } from '@/helpers/serverClock'
import { useTransientNotice } from '@/hooks/useTransientNotice'
import type { NotificationItem } from '@/types/notifications'
import { FilterTabs } from './NotificationFilters'
import { NotificationList } from './NotificationList'
import { NoticeBar, NotificationsEmpty, NotificationsSkeleton } from './NotificationStates'
import { ResponsesSection } from './ResponsesSection'
import { notificationPanel, useOpenResponseId } from './responseDialogStore'

interface NotificationsPanelProps {
  open: boolean
  onClose: () => void
}

function markedText(count: number): string {
  return count === 1 ? 'Marcaste 1 aviso como leído' : `Marcaste ${count} avisos como leídos`
}

/**
 * Panel de avisos en PC: lateral derecho de ~440 px sobre la app atenuada. Se apoya en el diálogo de
 * Headless UI (foco atrapado, Escape, el foco vuelve a la campana) y lleva "Esperan tu respuesta" arriba,
 * la lista por día debajo y el acceso a la página completa.
 */
export function NotificationsPanel({ open, onClose }: NotificationsPanelProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: user } = useAuth()
  const userId = user?.id
  const summary = useNotificationSummary()
  const responses = usePendingResponses()
  const actions = useNotificationActions()
  const now = useServerNow(1000)
  const openResponseId = useOpenResponseId()
  const { notice, show } = useTransientNotice()
  const [filter, setFilter] = useState<NotificationFilter>('all')

  // Con el panel abierto, un aviso nuevo no suma un aviso flotante: ya se ve en el panel.
  useEffect(() => {
    notificationPanel.setOpen(open)
    return () => notificationPanel.setOpen(false)
  }, [open])

  // Una hoja de respuesta abierta (por "Ver" o por un aviso nuevo) tapa el panel: este se retira.
  useEffect(() => {
    if (open && openResponseId) onClose()
  }, [open, openResponseId, onClose])

  // Al cerrar, las tarjetas ya resueltas o vencidas salen de "Esperan tu respuesta".
  useEffect(() => {
    if (!open) return
    return () => dropSettledResponses(queryClient, userId, serverNowMs())
  }, [open, queryClient, userId])

  const filters = useMemo<NotificationListFilters>(
    () => ({ filter, topic: null, q: '', pageSize: 15 }),
    [filter],
  )

  const handleOpen = useCallback(
    (item: NotificationItem) => {
      if (!item.read) actions.markAsRead([item.id]).catch(() => undefined)
      onClose()
      navigate(notificationDestination(item) ?? `/notifications?item=${encodeURIComponent(item.id)}`)
    },
    [actions, navigate, onClose],
  )

  const handleMarkAll = () => {
    actions
      .markAllAsRead()
      .then((count) => show({ text: markedText(count) }))
      .catch(() => show({ text: 'No pudimos marcar los avisos como leídos.' }))
  }

  const goToPage = () => {
    onClose()
    navigate('/notifications')
  }

  const showResponses = filter !== 'unread' && responses.items.length > 0
  const nowMs = now.getTime()

  return (
    <Headless.Dialog open={open} onClose={onClose} className="relative z-50">
      <Headless.DialogBackdrop
        transition
        className="fixed inset-x-0 top-[60px] bottom-0 bg-black/45 transition-opacity duration-200 ease-(--ease-out) data-closed:opacity-0"
      />
      <div className="fixed top-[68px] right-3 bottom-3 flex w-full max-w-[440px] justify-end">
        <Headless.DialogPanel
          transition
          className="flex h-full w-full flex-col overflow-hidden rounded-[22px] border border-border bg-surface shadow-2xl outline-none transition-[translate,opacity] duration-200 ease-(--ease-out) data-closed:translate-x-3 data-closed:opacity-0 motion-reduce:transition-opacity motion-reduce:data-closed:translate-x-0"
        >
          <header className="flex shrink-0 flex-col gap-1 px-5 pt-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <Headless.DialogTitle className="text-xl font-semibold text-fg">Avisos</Headless.DialogTitle>
                {summary.unread > 0 ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-selected px-2.5 py-0.5 text-xs font-semibold text-accent">
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
                    {summary.unread} sin leer
                  </span>
                ) : null}
              </div>
              <button type="button" onClick={onClose} aria-label="Cerrar avisos" className={`${SHEET_CLOSE_BUTTON_CLASS} -mr-2`}>
                <XMarkIcon aria-hidden="true" className="size-[22px]" />
              </button>
            </div>
            <p className="sr-only" aria-live="polite">
              {describeUnread(summary.unread, summary.pendingResponses)}
            </p>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleMarkAll}
                disabled={summary.unread === 0 || actions.isMarkingAll}
                className={`${ACCENT_LINK} gap-1.5 disabled:opacity-50`}
              >
                <CheckIcon aria-hidden="true" className="size-4" />
                Marcar todo como leído
              </button>
              <Link to={NOTIFICATION_SETTINGS_PATH} onClick={onClose} className={`${ACCENT_LINK} gap-1.5`}>
                <Cog6ToothIcon aria-hidden="true" className="size-4" />
                Qué me avisan
              </Link>
            </div>
            <FilterTabs value={filter} onChange={setFilter} unread={summary.unread} pendingResponses={summary.pendingResponses} />
          </header>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 pt-3 pb-2">
            {showResponses ? <ResponsesSection items={responses.items} nowMs={nowMs} variant="panel" /> : null}
            {filter === 'needs-response' ? (
              responses.isLoading ? (
                <NotificationsSkeleton rows={2} />
              ) : responses.items.length === 0 ? (
                <NotificationsEmpty title="No tienes avisos por responder." description="Cuando algo necesite tu respuesta, aparecerá aquí." />
              ) : null
            ) : (
              <NotificationList
                filters={filters}
                variant="panel"
                hasResponses={showResponses}
                isFiltered={filter === 'unread'}
                onOpen={handleOpen}
                onClearFilters={() => setFilter('all')}
              />
            )}
          </div>

          <NoticeBar notice={notice} className="shrink-0 px-3 empty:hidden" />
          <footer className="shrink-0 border-t border-hairline p-3">
            <button type="button" onClick={goToPage} className={`${SECONDARY_BUTTON} w-full`}>
              Ver todos los avisos
            </button>
          </footer>
        </Headless.DialogPanel>
      </div>
    </Headless.Dialog>
  )
}

