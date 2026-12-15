import { ArrowLeftIcon, ArrowRightIcon, CheckBadgeIcon, FunnelIcon, RectangleStackIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { DetailHeading, FaceReviewDetail } from '@/components/face-review/FaceReviewDetail'
import { FaceReviewFilters, type FaceReviewFilterValues } from '@/components/face-review/FaceReviewFilters'
import { EmptyState, ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { RefreshNotice } from '@/components/face-review/RefreshNotice'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { BottomSheet, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { Button } from '@/components/ui/Button'
import { chileDayKey } from '@/helpers/chileTime'
import {
  CAMERA_PARAM,
  DEFAULT_RANGE_DAYS,
  PAGE_PARAM,
  PASSAGE_PARAM,
  RANGE_PARAM,
  REASON_PARAM,
  STATUS_PARAM,
  canViewReviewImages,
  directionLabel,
  formatPassageWhen,
  loadErrorMessage,
  nextPendingItem,
  rangeStartIso,
  readPage,
  readRangeDays,
  readReviewReason,
  readReviewStatus,
  reviewedFilterOf,
  statusChipOf,
  withKeptItem,
} from '@/helpers/faceReviewView'
import { DETAIL, QUEUE } from '@/helpers/faceReviewViewText'
import { useFaceReviewPassages } from '@/hooks/useFaceReview'
import { useFaceReviewCameras } from '@/hooks/useFaceReviewCameras'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import { FACE_REVIEW_PAGE_SIZE, type FaceReviewItem } from '@/types/faceReview'

interface FaceReviewRowProps {
  item: FaceReviewItem
  selected: boolean
  now: Date
  onSelect: () => void
}

function FaceReviewRow({ item, selected, now, onSelect }: FaceReviewRowProps) {
  const chip = statusChipOf(item)
  const camera = item.cameraName ?? QUEUE.noCamera
  const entry = item.direction === 'entry'
  const when = formatPassageWhen(item.crossedAt, now)
  const detail = [directionLabel(item.direction), when, item.hasFace ? null : QUEUE.noCrop].filter(Boolean).join(' · ')
  const Arrow = entry ? ArrowRightIcon : ArrowLeftIcon

  return (
    <li className={clsx('flex items-center rounded-[14px] [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline', selected ? 'bg-selected ring-1 ring-accent ring-inset' : 'pointer-fine:hover:bg-surface-2/60')}>
      <button
        type="button"
        data-row-id={item.passageId}
        aria-pressed={selected}
        aria-label={`${camera}, ${detail}, ${chip.label}`}
        onClick={onSelect}
        className="grid min-h-[68px] min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[14px] px-3 py-2.5 text-left transition-[scale] duration-150 ease-(--ease-out) active:scale-[0.99] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100 @[640px]:px-4"
      >
        <span aria-hidden="true" className={clsx('flex size-10 shrink-0 items-center justify-center rounded-full', entry ? 'bg-success/12 text-success' : 'bg-selected text-accent')}>
          <Arrow className="size-[18px]" />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <b className="truncate text-[15px] font-semibold text-fg" title={camera}>
            {camera}
          </b>
          <small className="truncate text-[13px] text-fg-muted">{detail}</small>
        </span>
        <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
      </button>
    </li>
  )
}

interface FaceReviewQueueProps {
  organizationId?: string
  /** Pasa a la pestaña de resultados (desde el estado "no hay pasos por revisar"). */
  onOpenResults: () => void
}

/**
 * Pestaña "Revisión": los pasos del acceso con una identificación del sistema, a ciegas. Lista a la izquierda (sin
 * imágenes) y detalle a la derecha; en celular el detalle es una hoja. Filtros, página y paso abierto viven en la URL.
 */
export function FaceReviewQueue({ organizationId, onOpenResults }: FaceReviewQueueProps) {
  const { params, update, open, dismiss } = useUpdateSearchParams()
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)
  const permissions = usePermissions()
  const canSeeImages = canViewReviewImages({ has: permissions.hasPermission, isSuperAdmin: permissions.isSuperAdmin })

  const status = readReviewStatus(params)
  const reason = readReviewReason(params, status)
  const days = readRangeDays(params)
  const camera = params.get(CAMERA_PARAM) ?? ''
  const page = readPage(params)
  const selectedId = params.get(PASSAGE_PARAM)

  const dayKey = chileDayKey(now)
  const from = useMemo(() => rangeStartIso(days, dayKey), [days, dayKey])
  const cameras = useFaceReviewCameras(!permissions.isSuperAdmin)
  const query = useFaceReviewPassages({
    page,
    limit: FACE_REVIEW_PAGE_SIZE,
    reviewed: reviewedFilterOf(status),
    reason,
    cameraId: camera === '' ? undefined : camera,
    from,
    organizationId,
  })

  const [kept, setKept] = useState<{ item: FaceReviewItem; index: number } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const refetchTries = useRef(0)

  const data = query.data
  const settled = data !== undefined && !query.isPlaceholderData
  // La fila recién guardada solo se sostiene mientras su paso siga abierto; al abrir otro se suelta sola.
  const activeKept = kept !== null && kept.item.passageId === selectedId ? kept : null
  const items = useMemo(() => withKeptItem(data?.items ?? [], activeKept), [data, activeKept])
  const total = data?.total ?? 0
  const limit = data?.limit ?? FACE_REVIEW_PAGE_SIZE
  const pageCount = Math.max(1, Math.ceil(total / limit))
  const byId = selectedId === null ? undefined : items.find((entry) => entry.passageId === selectedId)
  // Nada se abre solo: abrir un paso lee su imagen y deja una lectura registrada, así que lo pide una persona.
  const selected = byId ?? null
  const detailReady = !query.isPlaceholderData
  const headingId = useId()

  const filtersActive = camera !== '' || reason !== undefined || days !== DEFAULT_RANGE_DAYS

  // Un paso que ya no está en la lista (enlace viejo) no deja el panel ni la hoja abiertos.
  useEffect(() => {
    if (settled && selectedId !== null && byId === undefined) update({ [PASSAGE_PARAM]: null })
  }, [settled, selectedId, byId, update])

  // Si al revisar se vació la página de pendientes, se vuelve a leer (o se retrocede una página).
  useEffect(() => {
    if (!settled || data === undefined || activeKept !== null) return
    if (data.items.length > 0) {
      refetchTries.current = 0
      return
    }
    if (status !== 'pending' || data.total === 0 || refetchTries.current >= 2) return
    refetchTries.current += 1
    if (page > 1) {
      const previous = Math.min(page - 1, Math.max(1, Math.ceil(data.total / data.limit)))
      update({ [PAGE_PARAM]: previous > 1 ? String(previous) : null })
    }
    else void query.refetch()
  }, [settled, data, activeKept, status, page, update, query])

  useEffect(() => {
    if (kept !== null && kept.item.passageId !== selectedId) setKept(null)
  }, [kept, selectedId])

  const announce = useCallback((message: string) => setAnnouncement(message), [])

  const changeFilters = (changes: Partial<FaceReviewFilterValues>) => {
    setKept(null)
    const next: Record<string, string | null> = { [PAGE_PARAM]: null, [PASSAGE_PARAM]: null }
    if ('status' in changes && changes.status !== undefined) {
      next[STATUS_PARAM] = changes.status === 'pending' ? null : changes.status
      // El motivo solo vale entre los revisados: al salir de ellos no queda colgado en la URL.
      if (changes.status !== 'reviewed') next[REASON_PARAM] = null
    }
    if ('reason' in changes) next[REASON_PARAM] = changes.reason ?? null
    if (changes.days !== undefined) next[RANGE_PARAM] = changes.days === DEFAULT_RANGE_DAYS ? null : String(changes.days)
    if ('camera' in changes) next[CAMERA_PARAM] = changes.camera ? changes.camera : null
    update(next)
  }
  const clearFilters = () => changeFilters({ reason: undefined, days: DEFAULT_RANGE_DAYS, camera: '' })

  const choose = (entry: FaceReviewItem) => {
    if (isDesktop || selectedId !== null) update({ [PASSAGE_PARAM]: entry.passageId })
    else open({ [PASSAGE_PARAM]: entry.passageId })
  }
  const closeSheet = () => dismiss({ [PASSAGE_PARAM]: null })
  const goToPage = (next: number) => {
    setKept(null)
    update({ [PAGE_PARAM]: next > 1 ? String(next) : null, [PASSAGE_PARAM]: null })
  }

  const announceNext = (entry: FaceReviewItem) =>
    announce(DETAIL.announceNext([entry.cameraName ?? QUEUE.noCamera, directionLabel(entry.direction), formatPassageWhen(entry.crossedAt, now)].filter(Boolean).join(', ')))

  const announceNone = (pendingCount: number | null) => announce(pendingCount === 0 ? DETAIL.noMorePending : DETAIL.noMorePendingHere)

  const goNext = async () => {
    const currentId = selected?.passageId ?? null
    const next = nextPendingItem(items, currentId)
    if (next) {
      choose(next)
      announceNext(next)
      return
    }
    if (status === 'pending' && total > 0) {
      const result = await query.refetch()
      const fresh = nextPendingItem(result.data?.items ?? [], currentId)
      if (fresh) {
        choose(fresh)
        announceNext(fresh)
        return
      }
      // Una página vacía por haber revisado todo lo de ella retrocede sola: no es "no quedan", quedan en la anterior.
      if (result.data !== undefined && result.data.items.length === 0 && page > 1 && result.data.total > 0) return
      announceNone(result.data?.pendingCount ?? null)
      return
    }
    announceNone(data?.pendingCount ?? null)
  }

  const reviewFirst = () => {
    const first = nextPendingItem(items, null)
    if (first) choose(first)
  }
  const firstPending = nextPendingItem(items, null)

  const noItems = settled && items.length === 0
  let content: ReactNode
  if (query.isLoading) {
    content = <ListSkeleton label={QUEUE.loading} rows={5} />
  } else if (data === undefined) {
    content = <LoadError message={loadErrorMessage(query.error, QUEUE.loadError)} onRetry={() => void query.refetch()} />
  } else if (noItems) {
    if (filtersActive) {
      content = (
        <EmptyState icon={FunnelIcon} title={QUEUE.emptyFilteredTitle}>
          {QUEUE.emptyFilteredBody}
          <div className="mt-3">
            <button type="button" className={SECONDARY_BUTTON} onClick={clearFilters}>
              {QUEUE.clearFilters}
            </button>
          </div>
        </EmptyState>
      )
    } else if (status === 'pending') {
      content = (
        <EmptyState icon={CheckBadgeIcon} title={QUEUE.emptyPendingTitle}>
          {QUEUE.emptyPendingBody(days)}
          <div className="mt-3">
            <button type="button" className={SECONDARY_BUTTON} onClick={onOpenResults}>
              {QUEUE.seeResults}
            </button>
          </div>
        </EmptyState>
      )
    } else {
      content = (
        <EmptyState icon={RectangleStackIcon} title={status === 'reviewed' ? QUEUE.emptyReviewedTitle : QUEUE.emptyAllTitle}>
          {status === 'reviewed' ? QUEUE.emptyReviewedBody : QUEUE.emptyAllBody}
        </EmptyState>
      )
    }
  } else {
    content = (
      <>
        <ul
          aria-busy={query.isPlaceholderData || undefined}
          inert={query.isPlaceholderData || undefined}
          className={clsx('transition-opacity duration-150 motion-reduce:transition-none', query.isPlaceholderData && 'opacity-55')}
        >
          {items.map((entry) => (
            <FaceReviewRow key={entry.passageId} item={entry} selected={selected?.passageId === entry.passageId} now={now} onSelect={() => choose(entry)} />
          ))}
        </ul>
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 border-t border-hairline px-3.5 pt-3 pb-1">
          <p className="text-xs text-fg-muted">{QUEUE.shown(items.length, total)}</p>
          {pageCount > 1 ? (
            <div className="flex items-center gap-2">
              <button type="button" className={SECONDARY_BUTTON} disabled={page <= 1 || query.isPlaceholderData} onClick={() => goToPage(page - 1)}>
                {QUEUE.previous}
              </button>
              <button type="button" className={SECONDARY_BUTTON} disabled={page >= pageCount || query.isPlaceholderData} onClick={() => goToPage(page + 1)}>
                {QUEUE.next}
              </button>
            </div>
          ) : null}
        </div>
      </>
    )
  }

  const renderDetail = (entry: FaceReviewItem, inSheet: boolean) => (
    <FaceReviewDetail
      key={entry.passageId}
      item={entry}
      organizationId={organizationId}
      canSeeImages={canSeeImages}
      now={now}
      inSheet={inSheet}
      shortcuts={isDesktop}
      onNext={() => void goNext()}
      onSaved={(saved) => setKept({ item: saved, index: Math.max(0, items.findIndex((candidate) => candidate.passageId === saved.passageId)) })}
      onAnnounce={announce}
    />
  )

  return (
    <div className="flex flex-col gap-5">
      <p role="status" className="sr-only">
        {announcement}
      </p>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(340px,5fr)_minmax(0,7fr)]">
        <section aria-labelledby={headingId} className="@container flex min-w-0 flex-col gap-3 rounded-[22px] border border-hairline bg-surface p-4 shadow-card @[640px]:p-5">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <h2 id={headingId} className="sr-only">
                {QUEUE.listLabel}
              </h2>
              <div className="min-w-0 flex-1">
                <FaceReviewFilters values={{ status, reason, days, camera }} cameras={cameras} onChange={changeFilters} />
              </div>
              {data !== undefined ? (
                <p className="pt-3 text-sm font-semibold text-fg tabular-nums" aria-live="polite">
                  {QUEUE.count(status, total)}
                </p>
              ) : null}
            </div>
          </div>
          <div className="border-t border-hairline" />
          {query.isError && data !== undefined ? <RefreshNotice error={query.error} fetching={query.isFetching} onRetry={() => void query.refetch()} /> : null}
          {content}
        </section>

        {isDesktop ? (
          <div className="flex max-h-[calc(100dvh-3rem)] min-h-[420px] flex-col overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card lg:sticky lg:top-6">
            {selected && !detailReady ? (
              <div role="status" aria-busy="true" className="flex min-h-[220px] flex-1 items-center justify-center p-6 text-center text-sm text-fg-muted motion-safe:animate-pulse">
                {DETAIL.loadingDetail}
              </div>
            ) : selected ? (
              renderDetail(selected, false)
            ) : (
              <div className="flex min-h-[220px] flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-fg-muted">
                <p>{QUEUE.placeholder}</p>
                {firstPending !== null && data !== undefined && !query.isPlaceholderData ? (
                  <Button color="brand" className={BRAND_BUTTON_FIT} onClick={reviewFirst}>
                    {QUEUE.reviewFirst}
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {!isDesktop && selected !== null && detailReady ? (
        <BottomSheet open onClose={closeSheet}>
          <BottomSheetHeader title={<DetailHeading item={selected} title={DETAIL.sheetTitle} />} closeLabel={DETAIL.close} />
          {renderDetail(selected, true)}
        </BottomSheet>
      ) : null}
    </div>
  )
}
