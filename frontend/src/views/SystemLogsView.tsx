import { ArrowDownTrayIcon, FunnelIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { EXPORT_LOGS_CAP, listAllSystemLogs } from '@/api/LogsAPI'
import type { RecordOpenedState } from '@/components/audit/AuditRow'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { LogDetailPane } from '@/components/logs/LogDetail'
import { LogFilterSheet, LogFilters } from '@/components/logs/LogFilters'
import { LogInsights } from '@/components/logs/LogInsights'
import { LogList } from '@/components/logs/LogList'
import { LogRow } from '@/components/logs/LogRow'
import { PeriodControl } from '@/components/records/PeriodControl'
import { RecordsAllGood, RecordsEmptyPeriod, RecordsLoadError, RecordsNoResults, RecordsSkeleton } from '@/components/records/RecordsStates'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { TraceRangeError } from '@/components/traceability/TracePageStates'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { saveBlobAsFile, toLocalIsoDate } from '@/helpers/download'
import { describeLogSummary } from '@/helpers/logLabels'
import {
  buildLogCsv,
  buildLogQuery,
  DEFAULT_LOG_FILTERS,
  hasActiveLogFilters,
  LOG_PARAMS,
  LOGS_QUERY_MAX_LENGTH,
  logFilterChanges,
  readLogFilters,
  type LogFilters as LogFilterValues,
} from '@/helpers/logsUrl'
import { rangeIncludesToday, resolveRecordsRange } from '@/helpers/recordsRange'
import { todayInputValue } from '@/helpers/traceRange'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { useSystemLogFeed, useSystemLogStats } from '@/hooks/useSystemLogs'

const LOGS_PATH = '/settings/logs'
const SEARCH_DEBOUNCE_MS = 350

function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

const WHEN_LABEL = { today: 'hoy', yesterday: 'ayer', '7d': 'en 7 días', '30d': 'en 30 días', custom: 'en el período' } as const

/**
 * Registros técnicos (solo super administrador): lo que pasó dentro de la plataforma, para
 * diagnosticar. Misma estructura que Auditoría, más sobria y densa. Estado en la URL.
 */
export function SystemLogsView() {
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)

  const filters = useMemo(() => readLogFilters(params), [params])
  const itemId = params.get(LOG_PARAMS.item)
  const openedFromList = (location.state as RecordOpenedState | null)?.recordOpened === true
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  const commit = useCallback(
    (changes: Readonly<Record<string, string | null>>, replace: boolean) => {
      const next = new URLSearchParams(params)
      for (const [name, value] of Object.entries(changes)) {
        if (value === null) next.delete(name)
        else next.set(name, value)
      }
      setParams(next, { replace })
    },
    [params, setParams],
  )

  const [search, setSearch] = useState(filters.query)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, LOGS_QUERY_MAX_LENGTH), SEARCH_DEBOUNCE_MS)
  const committedQuery = useRef(filters.query)
  useEffect(() => {
    if (debouncedSearch === committedQuery.current) return
    committedQuery.current = debouncedSearch
    commit({ [LOG_PARAMS.query]: debouncedSearch || null }, true)
    // Solo al terminar de escribir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch])
  useEffect(() => {
    if (filters.query === committedQuery.current) return
    committedQuery.current = filters.query
    setSearch(filters.query)
  }, [filters.query])

  const changeFilters = (next: LogFilterValues) => commit(logFilterChanges({ ...next, query: filters.query }), true)
  const clearFilters = () => {
    setSearch('')
    committedQuery.current = ''
    commit(logFilterChanges(DEFAULT_LOG_FILTERS), true)
  }

  const hrefFor = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params)
      next.set(LOG_PARAMS.item, id)
      return `${LOGS_PATH}?${next.toString()}`
    },
    [params],
  )

  const closeDetail = () => {
    const closing = itemId
    if (openedFromList) navigate(-1)
    else commit({ [LOG_PARAMS.item]: null }, true)
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  const { preset, from: customFrom, to: customTo } = filters.range
  const todayKey = todayInputValue(now)
  const resolution = useMemo(
    () => resolveRecordsRange({ preset, from: customFrom, to: customTo }, new Date()),
    // `todayKey` renueva "hoy" al cambiar el día.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preset, customFrom, customTo, todayKey],
  )
  const range = resolution.ok ? { from: resolution.from, to: resolution.to } : null
  const rangeKey = range ? `${range.from}|${range.to}` : 'invalid'

  const query = useMemo(
    () => buildLogQuery(filters, range),
    // `range` se resume en `rangeKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters, rangeKey],
  )
  const feed = useSystemLogFeed({ query, enabled: range !== null, watch: rangeIncludesToday(filters.range, now) })
  const statsRange = useMemo(() => ({ startDate: range?.from, endDate: range?.to }), [range?.from, range?.to])
  const stats = useSystemLogStats(statsRange, range !== null)

  /** Un error común del resumen: la lista queda en errores y fatales con ese mensaje en la búsqueda. */
  const pickError = (message: string) => {
    const text = message.trim().slice(0, LOGS_QUERY_MAX_LENGTH)
    setSearch(text)
    committedQuery.current = text
    commit({ ...logFilterChanges({ ...filters, level: 'error', query: text }) }, true)
  }

  const summary = stats.data ? describeLogSummary(stats.data, WHEN_LABEL[preset]) : null

  const exportLogs = async () => {
    if (exporting || !range) return
    setExporting(true)
    try {
      const result = await listAllSystemLogs(query)
      if (result.items.length === 0) {
        toast.error('No hay registros para exportar con estos filtros.')
        return
      }
      saveBlobAsFile(new Blob([buildLogCsv(result.items)], { type: 'text/csv;charset=utf-8' }), `registros-tecnicos_${toLocalIsoDate(new Date())}.csv`)
      if (result.truncated) {
        toast.info(`Se exportaron los primeros ${EXPORT_LOGS_CAP.toLocaleString('es-CL')} de ${result.total.toLocaleString('es-CL')}. Acota el período para el resto.`)
      } else {
        toast.success('Registros exportados')
      }
    } catch {
      toast.error('No se pudieron exportar los registros. Inténtalo de nuevo.')
    } finally {
      setExporting(false)
    }
  }

  const isFiltered = filters.level !== 'all' || filters.service !== '' || filters.type !== '' || filters.query !== ''
  const rowLink = { replace: itemId !== null, fromList: itemId === null || openedFromList }

  let body: ReactNode
  if (!resolution.ok) {
    body = <TraceRangeError message={resolution.error} />
  } else if (feed.isLoading) {
    body = <RecordsSkeleton label="Cargando los registros técnicos" />
  } else if (feed.isError) {
    body = <RecordsLoadError message={feed.error?.message} onRetry={feed.refetch} />
  } else if (feed.rows.length === 0 && feed.pendingCount === 0) {
    if (filters.level === 'error' && filters.service === '' && filters.type === '' && filters.query === '') {
      body = <RecordsAllGood title="Sin errores en este período" description="Todo respondió bien." />
    } else if (isFiltered) {
      body = <RecordsNoResults onClear={clearFilters} />
    } else {
      body = (
        <RecordsEmptyPeriod
          title="No hay registros en este período"
          description="Prueba con un período más largo."
          onWiden={preset === '30d' ? undefined : () => changeFilters({ ...filters, range: { preset: '30d', from: '', to: '' } })}
        />
      )
    }
  } else {
    body = (
      <LogList
        rows={feed.rows}
        total={feed.total}
        hasMore={feed.hasMore}
        isFetchingMore={feed.isFetchingMore}
        onMore={feed.fetchMore}
        pendingCount={feed.pendingCount}
        onReveal={feed.revealPending}
        now={now}
        renderRow={(row) => <LogRow row={row} href={hrefFor(row.id)} selected={row.id === itemId} {...rowLink} />}
      />
    )
  }

  const detail = itemId ? (
    <LogDetailPane key={itemId} id={itemId} initial={feed.rows.find((row) => row.id === itemId)} onClose={closeDetail} hrefFor={hrefFor} />
  ) : null

  const actions = (
    <>
      <TraceSearch value={search} onChange={setSearch} label="Buscar en los mensajes" className="min-w-0 flex-1 basis-56 lg:w-80 lg:flex-none" />
      <button type="button" aria-label="Exportar" className={SECONDARY_BUTTON} disabled={exporting || range === null} onClick={() => void exportLogs()}>
        <ArrowDownTrayIcon aria-hidden="true" className="size-[18px]" />
        <span className="max-lg:hidden">{exporting ? 'Exportando…' : 'Exportar'}</span>
      </button>
      {!isDesktop ? (
        <button type="button" aria-label="Filtros" className={`${SECONDARY_BUTTON} relative`} onClick={() => setFiltersOpen(true)}>
          <FunnelIcon aria-hidden="true" className="size-[18px]" />
          {hasActiveLogFilters(filters) ? <span aria-hidden="true" className="absolute top-2 right-2 size-2 rounded-full bg-accent" /> : null}
        </button>
      ) : null}
    </>
  )

  return (
    <div>
      <ModuleHeader title="Registros técnicos" subtitle="Solo para el Super Administrador." actions={actions} />

      <div className="flex flex-col gap-5 lg:gap-[22px]">
        <p aria-live="polite" className="flex min-h-6 flex-wrap items-baseline gap-x-2 text-sm text-fg-muted">
          {summary
            ? summary.map((part, index) => (
                <span key={part} className={index === 0 && stats.data && stats.data.errorCount > 0 ? 'font-semibold text-danger' : index === 1 ? 'font-semibold text-fg' : undefined}>
                  {index > 0 ? <span aria-hidden="true">· </span> : null}
                  {part}
                </span>
              ))
            : null}
        </p>

        {isDesktop ? (
          <LogFilters filters={filters} onChange={changeFilters} onClear={clearFilters} now={now} />
        ) : (
          <PeriodControl layout="inline" value={filters.range} onChange={(next) => changeFilters({ ...filters, range: next })} now={now} />
        )}

        {stats.data ? <LogInsights stats={stats.data} onPickError={pickError} /> : null}

        <ListDetailLayout list={body} detail={detail} placeholder="Elige un registro para ver su detalle." isDesktop={isDesktop} />
      </div>

      {!isDesktop ? (
        <LogFilterSheet
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          total={stats.data?.totalLogs ?? null}
          filters={filters}
          onChange={changeFilters}
          onClear={clearFilters}
          now={now}
        />
      ) : null}
    </div>
  )
}
