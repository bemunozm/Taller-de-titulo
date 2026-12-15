import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { CheckIcon, Cog6ToothIcon, MagnifyingGlassIcon, TrashIcon } from '@heroicons/react/24/outline'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { DANGER_ACTION, DANGER_SOLID_BUTTON } from '@/components/household/panelParts'
import { FilterTabs, TopicChips } from '@/components/notifications/NotificationFilters'
import { NotificationDetail } from '@/components/notifications/NotificationDetail'
import { NotificationList } from '@/components/notifications/NotificationList'
import {
  NoticeBar,
  NotificationNotFound,
  NotificationsEmpty,
  NotificationsSkeleton,
} from '@/components/notifications/NotificationStates'
import { ResponsesSection } from '@/components/notifications/ResponsesSection'
import { responseDialog } from '@/components/notifications/responseDialogStore'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import {
  hasActiveFilters,
  isActionable,
  NOTIFICATION_SETTINGS_PATH,
  readViewState,
  viewStateChanges,
  type NotificationFilter,
} from '@/helpers/notifications'
import { dropSettledResponses, type NotificationListFilters } from '@/helpers/notificationsCache'
import { useAuth } from '@/hooks/useAuth'
import { useTransientNotice } from '@/hooks/useTransientNotice'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop, useMediaQuery } from '@/hooks/useMediaQuery'
import {
  useAvailableTopics,
  useNotificationActions,
  useNotificationDetail,
  useNotificationSummary,
  usePendingResponses,
} from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import { serverNowMs } from '@/helpers/serverClock'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import type { NotificationItem, NotificationTopic } from '@/types/notifications'

/** Botón de solo ícono de la cabecera en celular: área táctil de 44 px. */
const ICON_ACTION =
  'inline-flex size-11 items-center justify-center rounded-xl text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40 pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100'

const PAGE_SIZE = 20

/**
 * Página de avisos (`/notifications`). PC: lista y panel de detalle lado a lado; celular: la lista a
 * página completa y el detalle a página completa. Todo el estado vive en la URL
 * (`?filter=&topic=&q=&item=`), así que se puede compartir y "Atrás" cierra el detalle.
 */
export function NotificationsView() {
  const { params, update, open, dismiss } = useUpdateSearchParams()
  const state = useMemo(() => readViewState(params), [params])
  const isDesktop = useIsDesktop()
  const isWide = useMediaQuery('(min-width: 640px)', true)
  const queryClient = useQueryClient()
  const { data: user } = useAuth()
  const userId = user?.id
  const summary = useNotificationSummary()
  const responses = usePendingResponses()
  const topics = useAvailableTopics()
  const actions = useNotificationActions()
  const now = useServerNow(1000)
  const { notice, show } = useTransientNotice()
  const [confirmAll, setConfirmAll] = useState(false)
  const [search, setSearch] = useState(state.q)
  const debouncedSearch = useDebouncedValue(search, 300)
  const [openedItem, setOpenedItem] = useState<NotificationItem | null>(null)
  const handledItemRef = useRef<string | null>(null)

  // La búsqueda se escribe en el campo y llega a la URL sin teclear en cada letra.
  useEffect(() => {
    if (debouncedSearch.trim() !== state.q.trim()) update(viewStateChanges({ q: debouncedSearch }))
    // Solo reacciona al texto escrito: `state.q` cambia por esa misma actualización.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch])

  // Al salir de la página, las tarjetas ya resueltas o vencidas dejan "Esperan tu respuesta".
  useEffect(() => () => dropSettledResponses(queryClient, userId, serverNowMs()), [queryClient, userId])

  const detailQuery = useNotificationDetail(state.item)
  const selected: NotificationItem | null =
    detailQuery.data ?? (openedItem !== null && openedItem.id === state.item ? openedItem : null)

  // Un enlace `?item=` a un aviso que sigue pidiendo respuesta abre la hoja para responder.
  const detailData = detailQuery.data
  useEffect(() => {
    if (!detailData || handledItemRef.current === detailData.id) return
    handledItemRef.current = detailData.id
    if (isActionable(detailData, serverNowMs())) responseDialog.open(detailData.id)
  }, [detailData])

  const listFilters = useMemo<NotificationListFilters>(
    () => ({ filter: state.filter, topic: state.topic, q: state.q, pageSize: PAGE_SIZE }),
    [state.filter, state.topic, state.q],
  )

  const setFilter = (filter: NotificationFilter) => update(viewStateChanges({ filter, item: null }))
  const setTopic = (topic: NotificationTopic | null) => update(viewStateChanges({ topic, item: null }))
  const clearFilters = () => {
    setSearch('')
    update(viewStateChanges({ filter: 'all', topic: null, q: '', item: null }))
  }

  const closeDetail = useCallback(() => {
    if (isDesktop) update(viewStateChanges({ item: null }))
    else dismiss(viewStateChanges({ item: null }))
  }, [isDesktop, update, dismiss])

  const handleOpen = (item: NotificationItem) => {
    if (!item.read) actions.markAsRead([item.id]).catch(() => undefined)
    setOpenedItem(item)
    handledItemRef.current = item.id
    if (isDesktop) update(viewStateChanges({ item: item.id }))
    else open(viewStateChanges({ item: item.id }))
  }

  const handleDelete = (item: NotificationItem) => {
    closeDetail()
    actions
      .remove(item.id)
      .then(() =>
        show({
          text: 'Aviso eliminado',
          actionLabel: 'Deshacer',
          onAction: () => {
            actions.restore(item.id).catch(() => show({ text: 'No pudimos deshacer la eliminación.' }))
          },
        }),
      )
      .catch(() => show({ text: 'No pudimos eliminar el aviso.' }))
  }

  const handleMarkAll = () => {
    actions
      .markAllAsRead()
      .then((count) => show({ text: count === 1 ? 'Marcaste 1 aviso como leído' : `Marcaste ${count} avisos como leídos` }))
      .catch(() => show({ text: 'No pudimos marcar los avisos como leídos.' }))
  }

  const handleDeleteAll = () => {
    setConfirmAll(false)
    actions
      .removeAll()
      .then((count) => show({ text: count === 1 ? 'Eliminaste 1 aviso' : `Eliminaste ${count} avisos` }))
      .catch(() => show({ text: 'No pudimos eliminar los avisos.' }))
  }

  const nowMs = now.getTime()
  const filtered = hasActiveFilters(state)
  const showResponses = state.filter !== 'unread' && state.q.trim() === '' && state.topic === null && responses.items.length > 0

  let detail: ReactNode = null
  if (state.item) {
    if (selected) {
      detail = <NotificationDetail key={selected.id} item={selected} onClose={closeDetail} onDelete={handleDelete} autoFocus={false} />
    } else if (detailQuery.isError) {
      detail = <NotificationNotFound onBack={closeDetail} />
    } else {
      detail = <NotificationsSkeleton rows={3} />
    }
  }

  const list = (
    <>
      {showResponses ? <ResponsesSection items={responses.items} nowMs={nowMs} variant="page" /> : null}
      {state.filter === 'needs-response' ? (
        responses.isLoading ? (
          <NotificationsSkeleton rows={2} />
        ) : responses.items.length === 0 ? (
          <NotificationsEmpty title="No tienes avisos por responder." description="Cuando algo necesite tu respuesta, aparecerá aquí." />
        ) : null
      ) : (
        <div className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
          <NotificationList
            filters={listFilters}
            variant="page"
            hasResponses={showResponses}
            isFiltered={filtered}
            selectedId={state.item}
            onOpen={handleOpen}
            onClearFilters={clearFilters}
          />
        </div>
      )}
    </>
  )

  return (
    <div className="flex flex-col gap-5">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3 lg:flex lg:flex-wrap lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.01em] text-fg">Avisos</h1>
          <p className="hidden text-sm text-fg-muted sm:block">Lo que pasa en el condominio y lo que espera tu respuesta.</p>
        </div>
        <label className="relative order-3 col-span-2 block w-full sm:w-72 lg:order-2 lg:ml-auto lg:col-span-1">
          <span className="sr-only">Buscar en los avisos</span>
          <MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-fg-muted" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value.slice(0, 100))}
            placeholder="Buscar en los avisos"
            className="min-h-11 w-full rounded-xl border border-border bg-surface pr-3 pl-10 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
        </label>
        {/* En celular las dos acciones van como íconos junto al título: lo que espera respuesta queda a la vista. */}
        <div className="-mr-2 flex items-center gap-2 sm:mr-0 lg:order-3">
          <button
            type="button"
            aria-label={isWide ? undefined : 'Marcar todo como leído'}
            className={isWide ? SECONDARY_BUTTON : ICON_ACTION}
            onClick={handleMarkAll}
            disabled={summary.unread === 0 || actions.isMarkingAll}
          >
            <CheckIcon aria-hidden="true" className={isWide ? 'size-[18px]' : 'size-[22px]'} />
            {isWide ? 'Marcar todo como leído' : null}
          </button>
          <Link to={NOTIFICATION_SETTINGS_PATH} aria-label={isWide ? undefined : 'Qué me avisan'} className={isWide ? SECONDARY_BUTTON : ICON_ACTION}>
            <Cog6ToothIcon aria-hidden="true" className={isWide ? 'size-[18px]' : 'size-[22px]'} />
            {isWide ? 'Qué me avisan' : null}
          </Link>
        </div>
      </header>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <FilterTabs
          value={state.filter}
          onChange={setFilter}
          unread={summary.unread}
          pendingResponses={summary.pendingResponses}
          className="lg:w-auto lg:min-w-[380px]"
        />
        <span aria-hidden="true" className="hidden h-7 w-px bg-border lg:block" />
        <TopicChips value={state.topic} topics={topics} onChange={setTopic} />
      </div>

      <ListDetailLayout list={list} detail={detail} placeholder="Elige un aviso para ver su detalle." isDesktop={isDesktop} />

      <div className="pointer-events-none fixed inset-x-4 bottom-[calc(88px+env(safe-area-inset-bottom))] z-40 flex justify-center lg:bottom-6">
        <NoticeBar notice={notice} className="pointer-events-auto w-full max-w-md empty:hidden" />
      </div>

      <div className="flex justify-end">
        <button type="button" className={DANGER_ACTION} onClick={() => setConfirmAll(true)}>
          <TrashIcon aria-hidden="true" className="size-[18px]" />
          Eliminar todos
        </button>
      </div>

      <BottomSheet open={confirmAll} onClose={() => setConfirmAll(false)} size="sm">
        <BottomSheetHeader title="¿Eliminar todos los avisos?" showClose={false} />
        <BottomSheetBody>
          <p className="text-sm text-fg-muted">
            Se borran todos los avisos de tu lista. Los que esperan una respuesta no se eliminan.
          </p>
        </BottomSheetBody>
        <BottomSheetFooter>
          <div className="flex justify-end gap-2.5">
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setConfirmAll(false)}>
              Cancelar
            </button>
            <button type="button" className={DANGER_SOLID_BUTTON} onClick={handleDeleteAll}>
              Eliminar todo
            </button>
          </div>
        </BottomSheetFooter>
      </BottomSheet>
    </div>
  )
}
