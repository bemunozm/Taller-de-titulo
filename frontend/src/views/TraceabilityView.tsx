import { ArrowDownTrayIcon, FunnelIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { listCameras } from '@/api/CameraAPI'
import {
  getAttemptStats,
  listAccessAttempts,
  listAllAttempts,
  listAnomalies,
  type AccessAttempt,
  type AnomalyListItem,
} from '@/api/DetectionsAPI'
import { listAllVehicleCrossings, listVehicleCrossings } from '@/api/VehicleCrossingsAPI'
import { getPedestrianPassageStats, listPedestrianPassages } from '@/api/PedestrianPassagesAPI'
import { AlertDetail } from '@/components/traceability/AlertDetail'
import { CrossingDetail } from '@/components/traceability/CrossingDetail'
import { DetailLoading } from '@/components/traceability/DetailStates'
import { LiveIndicator } from '@/components/traceability/LiveIndicator'
import { PersonDetail } from '@/components/traceability/PersonDetail'
import { ModuleBreadcrumb } from '@/components/settings/ModuleBreadcrumb'
import { TraceFilterSheet, TraceFilters, type CameraOption } from '@/components/traceability/TraceFilters'
import { TraceList } from '@/components/traceability/TraceList'
import {
  PeopleNotConfigured,
  TraceEmpty,
  TraceListSkeleton,
  TraceLoadError,
  TraceNoResults,
  TraceRangeError,
} from '@/components/traceability/TracePageStates'
import { AlertRow, CrossingRow, PersonRow, VehicleRow } from '@/components/traceability/TraceRows'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { TraceTotals, type TraceTotal } from '@/components/traceability/TraceTotals'
import { VehicleDetail } from '@/components/traceability/VehicleDetail'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { ANOMALY_AI_POLL_MAX_UPDATES, ANOMALY_AI_POLL_MS } from '@/helpers/anomaly'
import { saveBlobAsFile, toLocalIsoDate } from '@/helpers/download'
import { buildVehicleCsv } from '@/helpers/traceCsv'
import { crossingIdFromRowId, vehicleRowId, vehicleRowTime } from '@/helpers/traceVehicleRows'
import { DEFAULT_RANGE_PRESET, resolveRange, todayInputValue } from '@/helpers/traceRange'
import {
  filterChanges,
  hasActiveFilters,
  NO_PLATE_RESULT,
  parseTab,
  readFilters,
  readInitialQuery,
  TRACE_PARAMS,
  type TraceFilters as TraceFilterValues,
  type TraceTab,
} from '@/helpers/traceUrl'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { TRACE_REFRESH_MS, useTraceFeed } from '@/hooks/useTraceFeed'
import { useVehicleTraceFeed } from '@/hooks/useVehicleTraceFeed'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'
import type { PedestrianPassageListItem } from '@/types/pedestrianPassage'

const TRACE_PATH = '/traceability'
const SEARCH_DEBOUNCE_MS = 350
/** Marca en `location.state` de que el detalle se abrió desde esta misma lista (cerrar = volver atrás). */
interface OpenedFromList {
  traceOpened?: boolean
}

const attemptTime = (attempt: AccessAttempt) => attempt.createdAt
const alertTime = (alert: AnomalyListItem) => alert.timestamp
const personTime = (passage: PedestrianPassageListItem) => passage.crossedAt
const attemptId = (attempt: AccessAttempt) => attempt.id
const crossingTime = (crossing: VehicleCrossingItem) => crossing.crossedAt
const crossingId = (crossing: VehicleCrossingItem) => crossing.id
const alertId = (alert: AnomalyListItem) => alert.id
const personId = (passage: PedestrianPassageListItem) => passage.id

const SEARCH_LABEL: Record<TraceTab, string> = {
  vehicles: 'Buscar patente',
  alerts: 'Buscar en lo que vio la IA',
  people: '',
}

const LIST_LABEL: Record<TraceTab, string> = {
  vehicles: 'Pasos de vehículos',
  alerts: 'Alertas',
  people: 'Pasos de personas',
}

const DEFAULT_FILTERS: TraceFilterValues = { range: { preset: DEFAULT_RANGE_PRESET, from: '', to: '' }, camera: '', result: '' }

/** Vuelve el foco a la fila que estaba abierta (el detalle se acaba de cerrar). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

interface TraceabilityViewProps {
  /** Pestaña que abre la ruta antigua (`/traceability/anomalies/:id` → alertas). */
  routeTab?: TraceTab
}

/**
 * Trazabilidad: tres listas (vehículos, alertas, personas) con el mismo filtro,
 * la misma fila y un detalle junto a la lista. Todo el estado vive en la URL:
 * `?tab=&item=&range=&camera=&result=`. Las rutas antiguas `/traceability/:id`
 * abren esta vista con ese registro ya seleccionado.
 */
export function TraceabilityView({ routeTab }: TraceabilityViewProps) {
  const { id: routeId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)
  const { hasPermission, isSuperAdmin } = usePermissions()

  const tab = parseTab(params.get(TRACE_PARAMS.tab)) ?? routeTab ?? 'vehicles'
  const itemId = params.get(TRACE_PARAMS.item) ?? routeId ?? null
  const openedFromList = (location.state as OpenedFromList | null)?.traceOpened === true
  // Quien solo ve las patentes de su familia no ve vehículos sin patente: ni se consultan ni se ofrece el filtro.
  const canSeeUnread = isSuperAdmin || hasPermission('condominium.view-all')
  const filters = useMemo(() => {
    const read = readFilters(params, tab)
    return !canSeeUnread && read.result === NO_PLATE_RESULT ? { ...read, result: '' } : read
  }, [params, tab, canSeeUnread])

  // `?q=` (p. ej. la patente desde Vehículos) es solo la búsqueda de partida: se toma una vez.
  const [search, setSearch] = useState(() => readInitialQuery(params))
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const debouncedSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)
  const query = tab === 'people' ? '' : debouncedSearch

  const canResolve = hasPermission('anomalies.resolve') || isSuperAdmin
  const canConfigureCameras = hasPermission('cameras.update') || isSuperAdmin

  // --- URL ---
  const commit = useCallback(
    (changes: Readonly<Record<string, string | null>>, replace: boolean) => {
      const next = new URLSearchParams(params)
      if (routeId) {
        // Se sale de la ruta antigua: la pestaña y el registro pasan a la URL.
        next.set(TRACE_PARAMS.tab, tab)
        if (!next.has(TRACE_PARAMS.item)) next.set(TRACE_PARAMS.item, routeId)
      }
      for (const [name, value] of Object.entries(changes)) {
        if (value === null) next.delete(name)
        else next.set(name, value)
      }
      if (routeId) navigate({ pathname: TRACE_PATH, search: `?${next.toString()}` }, { replace })
      else setParams(next, { replace })
    },
    [params, routeId, tab, navigate, setParams],
  )

  // Una vez tomada la búsqueda inicial se quita de la URL: si no, recargar la volvería a aplicar aunque se haya borrado.
  const hasInitialQuery = params.has(TRACE_PARAMS.query)
  useEffect(() => {
    if (hasInitialQuery) commit({ [TRACE_PARAMS.query]: null }, true)
    // Solo al abrir con `?q=`: `commit` cambia con cada parámetro y no debe volver a disparar el efecto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasInitialQuery])

  const hrefFor = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params)
      next.set(TRACE_PARAMS.tab, tab)
      next.set(TRACE_PARAMS.item, id)
      return `${TRACE_PATH}?${next.toString()}`
    },
    [params, tab],
  )

  const changeTab = (next: TraceTab) => {
    setSearch('')
    commit({ [TRACE_PARAMS.tab]: next, [TRACE_PARAMS.item]: null, [TRACE_PARAMS.result]: null }, false)
  }
  const changeFilters = (next: TraceFilterValues) => commit(filterChanges(next), true)
  const clearFilters = () => {
    setSearch('')
    commit(filterChanges(DEFAULT_FILTERS), true)
  }
  const closeDetail = () => {
    const closing = itemId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: así "atrás" del navegador y
    // "Volver" del celular hacen lo mismo y no quedan entradas repetidas. Con un enlace directo no hay a dónde volver.
    if (openedFromList && !routeId) navigate(-1)
    else commit({ [TRACE_PARAMS.item]: null }, true)
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Rango ---
  const { preset, from: customFrom, to: customTo } = filters.range
  const todayKey = todayInputValue(now)
  const resolution = useMemo(
    () => resolveRange({ preset, from: customFrom, to: customTo }, new Date()),
    // `todayKey` renueva "hoy" al cambiar el día sin recalcular cada minuto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preset, customFrom, customTo, todayKey],
  )
  const range = resolution.ok ? { from: resolution.from, to: resolution.to } : null
  const rangeKey = range ? `${range.from}|${range.to}` : 'invalid'

  // --- Cámaras ---
  const camerasQuery = useQuery({ queryKey: ['cameras'], queryFn: listCameras, retry: false, staleTime: 5 * 60_000 })
  const cameraOptions: CameraOption[] = useMemo(
    () => (camerasQuery.data ?? []).map((camera) => ({ id: camera.id, name: camera.name || camera.location || 'Cámara sin nombre' })),
    [camerasQuery.data],
  )

  // --- Listas (solo la de la pestaña abierta consulta) ---
  // Vehículos = intentos con patente + vehículos que cruzaron sin patente leída (si se ve toda la trazabilidad).
  const onlyNoPlate = filters.result === NO_PLATE_RESULT
  const attemptsEnabled = tab === 'vehicles' && range !== null && !onlyNoPlate
  const crossingsEnabled =
    tab === 'vehicles' && range !== null && canSeeUnread && (filters.result === '' || onlyNoPlate) && query === ''
  const attempts = useTraceFeed<AccessAttempt>({
    queryKey: ['detections', 'attempts', rangeKey, filters.camera, filters.result, query],
    fetchPage: (offset, limit) =>
      listAccessAttempts({
        decision: onlyNoPlate ? '' : filters.result,
        cameraId: filters.camera,
        from: range?.from,
        to: range?.to,
        search: query,
        limit,
        offset,
      }),
    getId: attemptId,
    getTime: attemptTime,
    enabled: attemptsEnabled,
    probeInterval: TRACE_REFRESH_MS,
  })
  const crossings = useTraceFeed<VehicleCrossingItem>({
    queryKey: ['detections', 'vehicle-crossings', rangeKey, filters.camera],
    fetchPage: (offset, limit) =>
      listVehicleCrossings({ readBy: 'none', counted: true, cameraId: filters.camera, from: range?.from, to: range?.to, limit, offset }),
    getId: crossingId,
    getTime: crossingTime,
    enabled: crossingsEnabled,
    probeInterval: TRACE_REFRESH_MS,
  })
  const vehicles = useVehicleTraceFeed({ attempts, crossings, attemptsEnabled, crossingsEnabled })
  const alerts = useTraceFeed<AnomalyListItem>({
    queryKey: ['anomalies', 'list', rangeKey, filters.camera, filters.result, query],
    fetchPage: (offset, limit) =>
      listAnomalies({
        status: filters.result ? (filters.result as AnomalyListItem['status']) : undefined,
        cameraId: filters.camera,
        from: range?.from,
        to: range?.to,
        search: query,
        limit,
        offset,
      }),
    getId: alertId,
    getTime: alertTime,
    enabled: tab === 'alerts' && range !== null,
    // Alertas se actualiza por el socket global; este refresco solo cubre la espera de la IA.
    refetchInterval: (current) =>
      current.state.data?.pages.some((page) => page.items.some((alert) => alert.aiStatus === 'pending')) &&
      current.state.dataUpdateCount < ANOMALY_AI_POLL_MAX_UPDATES
        ? ANOMALY_AI_POLL_MS
        : false,
  })
  const people = useTraceFeed<PedestrianPassageListItem>({
    queryKey: ['pedestrian-passages', 'list', rangeKey, filters.camera, filters.result],
    fetchPage: (offset, limit) =>
      listPedestrianPassages({
        cameraId: filters.camera,
        direction: filters.result === 'entry' || filters.result === 'exit' ? filters.result : undefined,
        from: range?.from,
        to: range?.to,
        limit,
        offset,
      }),
    getId: personId,
    getTime: personTime,
    enabled: tab === 'people' && range !== null,
    probeInterval: TRACE_REFRESH_MS,
  })
  const feed = tab === 'vehicles' ? vehicles : tab === 'alerts' ? alerts : people

  // --- Totales ---
  const vehicleStats = useQuery({
    queryKey: ['detections', 'stats', rangeKey],
    queryFn: () => getAttemptStats({ from: range?.from, to: range?.to }),
    enabled: attemptsEnabled,
    refetchInterval: TRACE_REFRESH_MS,
    retry: false,
  })
  const peopleStats = useQuery({
    queryKey: ['pedestrian-passages', 'stats', rangeKey, filters.camera],
    queryFn: () => getPedestrianPassageStats({ from: range?.from ?? '', to: range?.to ?? '', cameraId: filters.camera || undefined }),
    enabled: tab === 'people' && range !== null,
    refetchInterval: TRACE_REFRESH_MS,
    retry: false,
  })
  const openAlerts = useQuery({
    queryKey: ['anomalies', 'open-count'],
    queryFn: async () => (await listAnomalies({ status: 'open', limit: 1 })).total,
    retry: false,
  })
  const openCount = openAlerts.data ?? 0

  const isToday = preset === 'today'
  const when = isToday ? ' hoy' : ''
  // `stats.pending` no cuenta los vencidos; la lista puede traer avisos pendientes ya vencidos, que se ven como "Sin respuesta".
  const totals: TraceTotal[] =
    tab === 'vehicles'
      ? [
          { value: vehicleStats.data?.total ?? null, label: `pasos${when}` },
          { value: vehicleStats.data?.denied ?? null, label: 'denegados', tone: 'danger' },
          { value: vehicleStats.data?.pending ?? null, label: 'por aprobar', tone: 'warning' },
          ...(crossingsEnabled ? [{ value: crossings.isLoading ? null : crossings.total, label: 'sin patente leída', tone: 'warning' } as const] : []),
        ]
      : tab === 'alerts'
        ? [
            { value: openAlerts.data ?? null, label: 'abiertas', tone: 'warning' },
            { value: feed.isLoading ? null : alerts.total, label: `alertas${when}` },
          ]
        : [
            { value: peopleStats.data?.entries ?? null, label: `entraron${when}`, tone: 'success' },
            { value: peopleStats.data?.exits ?? null, label: `salieron${when}`, tone: 'accent' },
          ]

  // --- Exportar (solo vehículos) ---
  const exportVehicles = async () => {
    if (exporting || !range) return
    setExporting(true)
    try {
      const [result, unread] = await Promise.all([
        attemptsEnabled
          ? listAllAttempts({ decision: filters.result, cameraId: filters.camera, from: range.from, to: range.to, search: query })
          : Promise.resolve({ items: [] as AccessAttempt[], total: 0, truncated: false }),
        crossingsEnabled
          ? listAllVehicleCrossings({ readBy: 'none', counted: true, cameraId: filters.camera, from: range.from, to: range.to })
          : Promise.resolve({ items: [] as VehicleCrossingItem[], total: 0, truncated: false }),
      ])
      if (result.items.length === 0 && unread.items.length === 0) {
        toast.error('No hay registros para exportar con estos filtros.')
        return
      }
      const csv = buildVehicleCsv(result.items, new Date(), unread.items)
      saveBlobAsFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `vehiculos_${toLocalIsoDate(new Date())}.csv`)
      if (result.truncated || unread.truncated) {
        toast.info(
          `Se exportaron los primeros ${result.items.length + unread.items.length} de ${result.total + unread.total}. Acota el rango para el resto.`,
        )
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
  // El rango por sí solo no filtra: un día sin movimiento es "vacío", no "nada coincide".
  const isFiltered = filters.camera !== '' || filters.result !== '' || query !== ''
  const rowLink = { replace: itemId !== null, fromList: itemId === null || openedFromList }
  const listProps = {
    label: LIST_LABEL[tab],
    total: feed.total,
    hasMore: feed.hasMore,
    isFetchingMore: feed.isFetchingMore,
    onMore: feed.fetchMore,
    pendingCount: feed.pendingCount,
    onReveal: feed.revealPending,
    now,
  }

  let body: ReactNode
  if (!resolution.ok) {
    body = <TraceRangeError message={resolution.error} />
  } else if (feed.isLoading) {
    body = (
      <div className="rounded-[22px] border border-hairline bg-surface shadow-card">
        <TraceListSkeleton />
      </div>
    )
  } else if (feed.isError) {
    body = <TraceLoadError tab={tab} message={feed.error?.message} onRetry={feed.refetch} />
  } else if (feed.rows.length === 0 && feed.pendingCount === 0) {
    body = isFiltered ? (
      <TraceNoResults onClear={clearFilters} />
    ) : tab === 'people' ? (
      <PeopleNotConfigured canConfigure={canConfigureCameras} />
    ) : (
      <TraceEmpty tab={tab} isToday={isToday} />
    )
  } else if (tab === 'vehicles') {
    body = (
      <TraceList
        {...listProps}
        rows={vehicles.rows}
        getId={vehicleRowId}
        getTime={vehicleRowTime}
        renderRow={(row) =>
          row.kind === 'attempt' ? (
            <VehicleRow attempt={row.attempt} now={now} href={hrefFor(row.id)} selected={row.id === itemId} {...rowLink} />
          ) : (
            <CrossingRow crossing={row.crossing} rowId={row.id} href={hrefFor(row.id)} selected={row.id === itemId} {...rowLink} />
          )
        }
      />
    )
  } else if (tab === 'alerts') {
    body = (
      <TraceList
        {...listProps}
        rows={alerts.rows}
        getId={alertId}
        getTime={alertTime}
        renderRow={(alert) => <AlertRow alert={alert} href={hrefFor(alert.id)} selected={alert.id === itemId} {...rowLink} />}
      />
    )
  } else {
    body = (
      <TraceList
        {...listProps}
        rows={people.rows}
        getId={personId}
        getTime={personTime}
        renderRow={(passage) => <PersonRow passage={passage} href={hrefFor(passage.id)} selected={passage.id === itemId} {...rowLink} />}
      />
    )
  }

  // --- Detalle ---
  let detail: ReactNode = null
  if (itemId) {
    const openCrossingId = tab === 'vehicles' ? crossingIdFromRowId(itemId) : null
    detail =
      tab === 'vehicles' ? (
        openCrossingId !== null ? (
          crossings.isLoading ? (
            <DetailLoading label="Detalle de un vehículo sin patente leída" onClose={closeDetail} />
          ) : (
            <CrossingDetail key={itemId} crossing={crossings.rows.find((row) => row.id === openCrossingId) ?? null} onClose={closeDetail} />
          )
        ) : (
          <VehicleDetail key={itemId} id={itemId} initial={attempts.rows.find((row) => row.id === itemId)} onClose={closeDetail} />
        )
      ) : tab === 'alerts' ? (
        <AlertDetail
          key={itemId}
          id={itemId}
          initial={alerts.rows.find((row) => row.id === itemId)}
          canResolve={canResolve}
          onClose={closeDetail}
        />
      ) : (
        <PersonDetail key={itemId} id={itemId} initial={people.rows.find((row) => row.id === itemId)} onClose={closeDetail} />
      )
  }

  const searchLabel = SEARCH_LABEL[tab]

  return (
    <div className="flex flex-col gap-5 lg:gap-[22px]">
      <div className="flex flex-col gap-1">
        <ModuleBreadcrumb current="Trazabilidad" />
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">Trazabilidad</h1>
            <LiveIndicator stale={feed.isStale} updatedAt={feed.dataUpdatedAt} />
          </div>
          <div className="flex w-full items-center gap-3 lg:w-auto">
            {searchLabel ? (
              <TraceSearch value={search} onChange={setSearch} label={searchLabel} className="flex-1 lg:w-80 lg:flex-none" />
            ) : (
              <span className="flex-1" />
            )}
            {tab === 'vehicles' ? (
              <button
                type="button"
                aria-label="Exportar"
                className={SECONDARY_BUTTON}
                disabled={exporting || range === null}
                onClick={() => void exportVehicles()}
              >
                <ArrowDownTrayIcon aria-hidden="true" className="size-[18px]" />
                <span className="max-lg:hidden">{exporting ? 'Exportando…' : 'Exportar'}</span>
              </button>
            ) : null}
            {!isDesktop ? (
              <button type="button" aria-label="Filtros" className={`${SECONDARY_BUTTON} relative`} onClick={() => setFiltersOpen(true)}>
                <FunnelIcon aria-hidden="true" className="size-[18px]" />
                {hasActiveFilters(filters) ? <span aria-hidden="true" className="absolute top-2 right-2 size-2 rounded-full bg-accent" /> : null}
              </button>
            ) : null}
          </div>
        </header>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-3 max-lg:w-full">
          <SegmentedControl
            aria-label="Qué registros ver"
            className="max-lg:w-full max-lg:*:min-w-0 max-lg:*:flex-1 max-lg:*:gap-1.5 max-lg:*:px-2 sm:max-lg:*:px-3.5"
            options={[
              { value: 'vehicles', label: 'Vehículos' },
              {
                value: 'alerts',
                label: 'Alertas',
                badge: openCount,
                badgeLabel: openCount === 1 ? '1 abierta' : `${openCount} abiertas`,
              },
              { value: 'people', label: 'Personas' },
            ]}
            value={tab}
            onChange={changeTab}
          />
          {isDesktop ? (
            <TraceFilters
              tab={tab}
              filters={filters}
              cameras={cameraOptions}
              onChange={changeFilters}
              onClear={clearFilters}
              now={now}
              withNoPlate={canSeeUnread}
            />
          ) : null}
        </div>
        <TraceTotals totals={totals} />
      </div>

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">{body}</div>
        {isDesktop ? (
          <div className="w-[480px] shrink-0 lg:sticky lg:top-6">
            {detail ?? (
              <div className="flex min-h-[220px] flex-col items-center justify-center rounded-[18px] border border-dashed border-border p-6 text-center">
                <p className="text-sm text-fg-muted">Elige un registro para ver su detalle</p>
              </div>
            )}
          </div>
        ) : (
          detail
        )}
      </div>

      {!isDesktop ? (
        <TraceFilterSheet
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          tab={tab}
          filters={filters}
          cameras={cameraOptions}
          onChange={changeFilters}
          onClear={clearFilters}
          now={now}
          withNoPlate={canSeeUnread}
        />
      ) : null}
    </div>
  )
}
