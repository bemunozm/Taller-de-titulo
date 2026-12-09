import { ArrowDownTrayIcon, FunnelIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { listAllAuditLogs, EXPORT_AUDIT_CAP } from '@/api/AuditAPI'
import { AuditDetailPane } from '@/components/audit/AuditDetailPane'
import { AuditFilterSheet, AuditFilters, type CondominiumChoice } from '@/components/audit/AuditFilters'
import { AuditList } from '@/components/audit/AuditList'
import { AuditMostActive } from '@/components/audit/AuditMostActive'
import { AuditRow, type RecordOpenedState } from '@/components/audit/AuditRow'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { PeriodControl } from '@/components/records/PeriodControl'
import { RecordsEmptyPeriod, RecordsLoadError, RecordsNoResults, RecordsSkeleton } from '@/components/records/RecordsStates'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { TraceRangeError } from '@/components/traceability/TracePageStates'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { TraceTotals, type TraceTotal } from '@/components/traceability/TraceTotals'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { buildAuditCsv } from '@/helpers/auditCsv'
import {
  AUDIT_PARAMS,
  AUDIT_QUERY_MAX_LENGTH,
  auditFilterChanges,
  buildAuditQuery,
  buildAuditTotalsQuery,
  countActiveAuditFilters,
  DEFAULT_AUDIT_FILTERS,
  readAuditFilters,
  type AuditFilters as AuditFilterValues,
} from '@/helpers/auditUrl'
import { saveBlobAsFile, toLocalIsoDate } from '@/helpers/download'
import { describeRecordsRange, lastDaysRange, rangeIncludesToday, resolveRecordsRange } from '@/helpers/recordsRange'
import { todayInputValue } from '@/helpers/traceRange'
import { useAuditActions, useAuditAreas, useAuditFeed, useAuditPeople, useAuditStats } from '@/hooks/useAuditLogs'
import { useCondominiums } from '@/hooks/useCondominiums'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import type { AuditLogRow } from '@/types/audit'

const AUDIT_PATH = '/settings/audit'
const SEARCH_DEBOUNCE_MS = 350

/** Vuelve el foco a la fila que estaba abierta (el detalle se acaba de cerrar). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/**
 * Auditoría: quién hizo qué, como una bitácora que se lee de corrido. Filtros, búsqueda y
 * paginación los resuelve el servidor; todo el estado vive en la URL (`?range=&person=&area=&kind=&reads=&q=&item=`).
 */
export function AuditLogsView() {
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)
  const { isSuperAdmin } = usePermissions()

  const filters = useMemo(() => readAuditFilters(params), [params])
  const itemId = params.get(AUDIT_PARAMS.item)
  const openedFromList = (location.state as RecordOpenedState | null)?.recordOpened === true

  const [filtersOpen, setFiltersOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  // --- URL ---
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

  // --- Búsqueda: se escribe con calma y llega a la URL (y al servidor) sin una petición por tecla ---
  const [search, setSearch] = useState(filters.query)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, AUDIT_QUERY_MAX_LENGTH), SEARCH_DEBOUNCE_MS)
  const committedQuery = useRef(filters.query)
  useEffect(() => {
    if (debouncedSearch === committedQuery.current) return
    committedQuery.current = debouncedSearch
    commit({ [AUDIT_PARAMS.query]: debouncedSearch || null }, true)
    // Solo al terminar de escribir: `commit` cambia con cada parámetro y no debe repetir la búsqueda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch])
  // Un cambio de la URL que no vino de escribir (limpiar filtros, volver atrás) actualiza el recuadro.
  useEffect(() => {
    if (filters.query === committedQuery.current) return
    committedQuery.current = filters.query
    setSearch(filters.query)
  }, [filters.query])

  const changeFilters = (next: AuditFilterValues) => commit(auditFilterChanges({ ...next, query: filters.query }), true)
  const clearFilters = () => {
    setSearch('')
    committedQuery.current = ''
    commit(auditFilterChanges({ ...DEFAULT_AUDIT_FILTERS, org: '' }), true)
  }

  const hrefFor = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params)
      next.set(AUDIT_PARAMS.item, id)
      return `${AUDIT_PATH}?${next.toString()}`
    },
    [params],
  )

  /** "Ver todo lo que pasó con esta cámara": la bitácora filtrada por esa cosa, de los últimos 90 días. */
  const entityHrefFor = useCallback(
    (log: AuditLogRow) => {
      const next = new URLSearchParams()
      const changes = auditFilterChanges({
        ...DEFAULT_AUDIT_FILTERS,
        org: filters.org,
        range: lastDaysRange(90, new Date()),
        entityType: log.entityType ?? '',
        entityId: log.entityId ?? '',
      })
      for (const [name, value] of Object.entries(changes)) if (value !== null) next.set(name, value)
      return `${AUDIT_PATH}?${next.toString()}`
    },
    [filters.org],
  )

  const closeDetail = () => {
    const closing = itemId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: "atrás" del navegador y
    // "Volver" del celular hacen lo mismo. Con un enlace directo no hay a dónde volver.
    if (openedFromList) navigate(-1)
    else commit({ [AUDIT_PARAMS.item]: null }, true)
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Período ---
  const { preset, from: customFrom, to: customTo } = filters.range
  const todayKey = todayInputValue(now)
  const resolution = useMemo(
    () => resolveRecordsRange({ preset, from: customFrom, to: customTo }, new Date()),
    // `todayKey` renueva "hoy" al cambiar el día sin recalcular cada minuto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preset, customFrom, customTo, todayKey],
  )
  const range = resolution.ok ? { from: resolution.from, to: resolution.to } : null
  const rangeKey = range ? `${range.from}|${range.to}` : 'invalid'

  // --- Datos ---
  const query = useMemo(
    () => buildAuditQuery(filters, range, { isSuperAdmin }),
    // `range` se resume en `rangeKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters, rangeKey, isSuperAdmin],
  )
  const feed = useAuditFeed({ query, enabled: range !== null, watch: rangeIncludesToday(filters.range, now) })
  // Los totales no dependen del tipo (Cambios, Sesiones…): al elegirlo no cambian ni desaparecen.
  const totalsQuery = useMemo(() => buildAuditTotalsQuery(query), [query])
  const stats = useAuditStats(totalsQuery, range !== null)
  const people = useAuditPeople(
    range ? { startDate: range.from, endDate: range.to, organizationId: isSuperAdmin && filters.org ? filters.org : undefined } : null,
  )
  const condominiums = useCondominiums(isSuperAdmin)
  const areas = useAuditAreas()
  const actionChoices = useAuditActions()
  const condominiumChoices: ReadonlyArray<CondominiumChoice> | null = isSuperAdmin
    ? (condominiums.data ?? []).map((org) => ({ id: org.id, name: org.name }))
    : null

  const totals: TraceTotal[] = [
    { value: stats.data?.totalLogs ?? null, label: 'acciones' },
    { value: stats.data?.people ?? null, label: 'personas' },
    { value: stats.data?.manualOpenings ?? null, label: 'aperturas a mano' },
  ]
  if (stats.data && stats.data.failedLogins !== null) totals.push({ value: stats.data.failedLogins, label: 'ingresos fallidos', tone: 'danger' })

  // --- Exportar ---
  const exportLogs = async () => {
    if (exporting || !range) return
    setExporting(true)
    try {
      const result = await listAllAuditLogs(query)
      if (result.items.length === 0) {
        toast.error('No hay registros para exportar con estos filtros.')
        return
      }
      const csv = buildAuditCsv(result.items)
      saveBlobAsFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `auditoria_${toLocalIsoDate(new Date())}.csv`)
      if (result.truncated) {
        toast.info(`Se exportaron los primeros ${EXPORT_AUDIT_CAP.toLocaleString('es-CL')} de ${result.total.toLocaleString('es-CL')}. Acota el período para el resto.`)
      } else {
        toast.success('Registros exportados')
      }
    } catch {
      toast.error('No se pudieron exportar los registros. Inténtalo de nuevo.')
    } finally {
      setExporting(false)
    }
  }

  // --- Cuerpo de la lista ---
  // El período por sí solo no filtra: un período sin actividad es "vacío", no "nada coincide".
  const isFiltered =
    filters.person !== '' || filters.area !== '' || filters.action !== '' || filters.kind !== 'all' || filters.includeReads || filters.query !== '' || filters.org !== '' || filters.entityType !== ''
  const rowLink = { replace: itemId !== null, fromList: itemId === null || openedFromList }

  let body: ReactNode
  if (!resolution.ok) {
    body = <TraceRangeError message={resolution.error} />
  } else if (feed.isLoading) {
    body = <RecordsSkeleton label="Cargando la bitácora" />
  } else if (feed.isError) {
    body = <RecordsLoadError message={feed.error?.message} onRetry={feed.refetch} />
  } else if (feed.rows.length === 0 && feed.pendingCount === 0) {
    body = isFiltered ? (
      <RecordsNoResults onClear={clearFilters} />
    ) : (
      <RecordsEmptyPeriod
        title="No hubo actividad en este período"
        description="Prueba con un período más largo."
        onWiden={preset === '30d' ? undefined : () => changeFilters({ ...filters, range: { preset: '30d', from: '', to: '' } })}
      />
    )
  } else {
    body = (
      <AuditList
        rows={feed.rows}
        total={feed.total}
        hasMore={feed.hasMore}
        isFetchingMore={feed.isFetchingMore}
        onMore={feed.fetchMore}
        pendingCount={feed.pendingCount}
        onReveal={feed.revealPending}
        now={now}
        renderRow={(log) => <AuditRow log={log} href={hrefFor(log.id)} selected={log.id === itemId} showOrganization={isSuperAdmin} {...rowLink} />}
      />
    )
  }

  const detail = itemId ? (
    <AuditDetailPane
      key={itemId}
      id={itemId}
      initial={feed.rows.find((row) => row.id === itemId)}
      onClose={closeDetail}
      entityHrefFor={entityHrefFor}
      showOrganization={isSuperAdmin}
    />
  ) : null

  const activeCount = countActiveAuditFilters(filters)
  const rangeText = resolution.ok ? describeRecordsRange(filters.range, now) : ''

  const actions = (
    <>
      <TraceSearch value={search} onChange={setSearch} label="Buscar por persona o acción" placeholder={isDesktop ? undefined : "Buscar"} className="min-w-0 flex-1 basis-56 lg:w-80 lg:flex-none" />
      <button type="button" aria-label="Exportar" className={SECONDARY_BUTTON} disabled={exporting || range === null} onClick={() => void exportLogs()}>
        <ArrowDownTrayIcon aria-hidden="true" className="size-[18px]" />
        <span className="max-lg:hidden">{exporting ? 'Exportando…' : 'Exportar'}</span>
      </button>
      {!isDesktop ? (
        <button type="button" aria-label="Filtros" className={`${SECONDARY_BUTTON} relative`} onClick={() => setFiltersOpen(true)}>
          <FunnelIcon aria-hidden="true" className="size-[18px]" />
          {activeCount > 0 ? <span aria-hidden="true" className="absolute top-2 right-2 size-2 rounded-full bg-accent" /> : null}
        </button>
      ) : null}
    </>
  )

  return (
    <div>
      <ModuleHeader title="Auditoría" subtitle="Quién hizo qué en Vigilia." actions={actions} />

      <div className="flex flex-col gap-5 lg:gap-[22px]">
        <div className="flex flex-col gap-2">
          {rangeText ? <p className="text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase">{rangeText}</p> : null}
          <TraceTotals totals={totals} />
          {stats.data ? (
            <AuditMostActive
              stats={stats.data}
              areaFiltered={filters.area !== ''}
              personFiltered={filters.person !== ''}
              onPickArea={(area) => changeFilters({ ...filters, area })}
              onPickPerson={(person) => changeFilters({ ...filters, person })}
            />
          ) : null}
        </div>

        {isDesktop ? (
          <AuditFilters
            filters={filters}
            people={people.data ?? []}
            areas={areas}
            actions={actionChoices}
            condominiums={condominiumChoices}
            onChange={changeFilters}
            onClear={clearFilters}
            now={now}
          />
        ) : (
          <PeriodControl layout="inline" value={filters.range} onChange={(next) => changeFilters({ ...filters, range: next })} now={now} />
        )}

        <ListDetailLayout list={body} detail={detail} placeholder="Elige un registro para ver su detalle." isDesktop={isDesktop} />
      </div>

      {!isDesktop ? (
        <AuditFilterSheet
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          total={feed.isLoading || feed.isError ? null : feed.total}
          filters={filters}
          people={people.data ?? []}
          areas={areas}
          actions={actionChoices}
          condominiums={condominiumChoices}
          onChange={changeFilters}
          onClear={clearFilters}
          now={now}
        />
      ) : null}
    </div>
  )
}
