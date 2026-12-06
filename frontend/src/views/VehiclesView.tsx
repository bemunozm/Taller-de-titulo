import { InformationCircleIcon, MagnifyingGlassIcon, PlusIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { getVehicleByPlate, getVehicleStats } from '@/api/VehicleAPI'
import { DetailFailure, DetailLoading } from '@/components/traceability/DetailStates'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { Button } from '@/components/ui/Button'
import { VehicleDeleteDialog } from '@/components/vehicles/VehicleDeleteDialog'
import { VehicleFilterBar } from '@/components/vehicles/VehicleFilterBar'
import { VehicleFormSheet, type VehicleFormMode, type VehicleFormTarget } from '@/components/vehicles/VehicleFormSheet'
import { VehicleList } from '@/components/vehicles/VehicleList'
import { VehiclePanel } from '@/components/vehicles/VehiclePanel'
import {
  VehicleNotFound,
  VehiclesEmpty,
  VehiclesLoadError,
  VehiclesNoResults,
  VehiclesSkeleton,
} from '@/components/vehicles/VehiclesPageStates'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import {
  DEFAULT_VEHICLE_FILTERS,
  hasActiveVehicleFilters,
  readVehicleFilters,
  SEARCH_MAX_LENGTH,
  toListParams,
  VEHICLE_PARAMS,
  vehicleFilterChanges,
  type VehicleFilters,
} from '@/helpers/vehicleFilters'
import { normalizePlate } from '@/helpers/visitsView'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useVehicleDetail } from '@/hooks/useVehicleDetail'
import { useVehicleList, vehicleResolvePlateKey, vehicleStatsKey } from '@/hooks/useVehicleList'
import { useVehiclePermissions } from '@/hooks/useVehiclePermissions'
import type { Vehicle, VehicleDetail } from '@/types/index'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LABEL = 'Buscar patente, marca o propietario'
const MISSING_MESSAGE = 'No encontramos ese vehículo.'
const DETAIL_LABEL = 'Detalle del vehículo'

interface OpenedFromList {
  vehicleOpened?: boolean
}

/** Devuelve el foco a la fila del vehículo que se cerró (la fila ya está pintada cuando corre el temporizador). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/**
 * Vehículos registrados: una lista que responde una sola pregunta, qué hace el portón cuando ve cada
 * patente, con un panel de información rápida al lado (en celular, una página completa). Quien ve todo
 * el condominio (`condominium.view-all`) ve todos los vehículos con pestañas, búsqueda y orden; el resto
 * ve los de su casa. Todo el estado vive en la URL: `?vehicle=`, `?new=1&plate=`, `?edit=`, `?plate=`,
 * `?group=`, `?inactive=1` y `?sort=`.
 */
export function VehiclesView() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)
  const { user, hasPermission } = usePermissions()
  const permissions = useVehiclePermissions()
  const { canCreate, canUpdate, canViewAll } = permissions
  const viewerId = user?.id ?? null

  // --- Filtros y búsqueda ---
  const urlFilters = useMemo(() => readVehicleFilters(params), [params])
  // Sin ver todo el condominio no hay pestañas, inactivos ni búsqueda: son pocos vehículos.
  const filters: VehicleFilters = canViewAll ? urlFilters : DEFAULT_VEHICLE_FILTERS
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, SEARCH_MAX_LENGTH), SEARCH_DEBOUNCE_MS)
  const query = canViewAll ? debouncedSearch : ''
  const hasFilters = hasActiveVehicleFilters(filters, query)

  const listParams = useMemo(() => toListParams(filters, query), [filters, query])
  const list = useVehicleList(listParams)
  const stats = useQuery({ queryKey: vehicleStatsKey, queryFn: getVehicleStats, enabled: canViewAll })

  // --- URL ---
  // Una sola actualización por evento: las funcionales de React Router no se encolan.
  const updateParams = useCallback(
    (changes: Readonly<Record<string, string | null>>) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          for (const [name, value] of Object.entries(changes)) {
            if (value === null) next.delete(name)
            else next.set(name, value)
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const vehicleId = params.get(VEHICLE_PARAMS.vehicle)
  const editId = params.get(VEHICLE_PARAMS.edit)
  const wantsCreate = params.get(VEHICLE_PARAMS.create) === '1'
  const plateParam = normalizePlate(params.get(VEHICLE_PARAMS.plate) ?? '')
  const openedFromList = (location.state as OpenedFromList | null)?.vehicleOpened === true

  const hrefFor = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params)
      next.set(VEHICLE_PARAMS.vehicle, id)
      next.delete(VEHICLE_PARAMS.edit)
      return `?${next.toString()}`
    },
    [params],
  )

  const changeFilters = (next: VehicleFilters) =>
    updateParams({ ...vehicleFilterChanges(next), [VEHICLE_PARAMS.vehicle]: null })
  const clearFilters = () => {
    setSearch('')
    updateParams(vehicleFilterChanges(DEFAULT_VEHICLE_FILTERS))
  }

  // --- Detalle ---
  // Vehículos que esta pantalla acaba de eliminar: el cambio de URL va en una transición y el refetch puede
  // pintarse antes, así que sin esto "Vehículo eliminado" iría seguido de "No encontramos ese vehículo".
  const deletedIdsRef = useRef<ReadonlySet<string>>(new Set())
  const listItem = list.vehicles.find((vehicle) => vehicle.id === vehicleId)
  const detail = useVehicleDetail(vehicleId, listItem, vehicleId !== null && deletedIdsRef.current.has(vehicleId))
  const selected: VehicleDetail | undefined = detail.vehicle

  const closeDetail = () => {
    const closing = vehicleId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: así "atrás" del navegador y "Volver"
    // del celular hacen lo mismo y no quedan entradas repetidas. Con un enlace directo no hay a dónde volver.
    if (openedFromList) navigate(-1)
    else updateParams({ [VEHICLE_PARAMS.vehicle]: null })
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Formulario ---
  const createTarget = useMemo<VehicleFormTarget | null>(
    () => (wantsCreate && canCreate ? { mode: 'create', plate: plateParam || undefined } : null),
    [wantsCreate, canCreate, plateParam],
  )
  const editListItem = list.vehicles.find((vehicle) => vehicle.id === editId)
  const editDetail = useVehicleDetail(editId, editListItem)
  const editVehicleId = editDetail.vehicle?.id
  // El formulario necesita un destino estable: un refetch del detalle no debe reiniciarlo mientras se escribe.
  const editTarget = useMemo<VehicleFormTarget | null>(
    () => (canUpdate && editDetail.vehicle ? { mode: 'edit', vehicle: editDetail.vehicle } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canUpdate, editVehicleId],
  )
  const formTarget = editTarget ?? createTarget

  const closeForm = () =>
    updateParams({ [VEHICLE_PARAMS.create]: null, [VEHICLE_PARAMS.edit]: null, [VEHICLE_PARAMS.plate]: null })

  const handleSaved = (vehicle: Vehicle, mode: VehicleFormMode) => {
    if (mode === 'create') {
      updateParams({ [VEHICLE_PARAMS.create]: null, [VEHICLE_PARAMS.plate]: null, [VEHICLE_PARAMS.vehicle]: vehicle.id })
    } else {
      updateParams({ [VEHICLE_PARAMS.edit]: null })
    }
  }

  const handleViewExisting = (id: string) =>
    updateParams({
      [VEHICLE_PARAMS.create]: null,
      [VEHICLE_PARAMS.plate]: null,
      [VEHICLE_PARAMS.edit]: null,
      [VEHICLE_PARAMS.vehicle]: id,
    })

  const [deleteTarget, setDeleteTarget] = useState<VehicleDetail | null>(null)
  // Filas recién eliminadas: se desvanecen (solo opacidad) hasta que el diálogo refresca la lista.
  const [leavingIds, setLeavingIds] = useState<ReadonlySet<string>>(new Set())
  const handleDeleted = (vehicle: VehicleDetail) => {
    deletedIdsRef.current = new Set(deletedIdsRef.current).add(vehicle.id)
    setLeavingIds((current) => new Set(current).add(vehicle.id))
    if (vehicle.id === vehicleId) updateParams({ [VEHICLE_PARAMS.vehicle]: null })
  }

  // --- Enlaces por patente (`?plate=KJTR42`) ---
  // Con `?new=1` la patente es el borrador del formulario; sin él, abre el vehículo que la tiene.
  const lookupPlate = !wantsCreate ? plateParam : ''
  const plateLookup = useQuery({
    // Clave propia y sin caché: resolver una patente siempre pregunta al servidor. Si no, un vehículo ya
    // eliminado (o un 404 de hace un rato) se reutilizaría desde la caché que comparte "Ver el vehículo" de Trazabilidad.
    queryKey: vehicleResolvePlateKey(lookupPlate),
    queryFn: () => getVehicleByPlate(lookupPlate),
    enabled: lookupPlate !== '',
    retry: false,
    staleTime: 0,
    gcTime: 0,
  })
  const handledPlateRef = useRef<string | null>(null)
  useEffect(() => {
    if (lookupPlate === '') {
      // El parámetro se fue: volver a llegar con la misma patente en esta instancia debe resolverse de nuevo.
      handledPlateRef.current = null
      return
    }
    if (handledPlateRef.current === lookupPlate) return
    if (plateLookup.data) {
      handledPlateRef.current = lookupPlate
      updateParams({ [VEHICLE_PARAMS.plate]: null, [VEHICLE_PARAMS.vehicle]: plateLookup.data.id })
    } else if (plateLookup.isError) {
      handledPlateRef.current = lookupPlate
      toast.info(getApiErrorStatus(plateLookup.error) === 404 ? MISSING_MESSAGE : 'No pudimos buscar ese vehículo.')
      updateParams({ [VEHICLE_PARAMS.plate]: null })
    }
  }, [lookupPlate, plateLookup.data, plateLookup.isError, plateLookup.error, updateParams])

  // Un `?edit=` a un vehículo que no existe (o que no es de la casa de quien mira): avisa y limpia el parámetro.
  useEffect(() => {
    if (editId && editDetail.isMissing) {
      toast.info(MISSING_MESSAGE)
      updateParams({ [VEHICLE_PARAMS.edit]: null })
    }
  }, [editId, editDetail.isMissing, updateParams])

  // --- Contenido ---
  const openCreate = () => updateParams({ [VEHICLE_PARAMS.create]: '1' })

  let content: ReactNode
  if (vehicleId && detail.isMissing) {
    content = <VehicleNotFound onBack={() => updateParams({ [VEHICLE_PARAMS.vehicle]: null })} />
  } else if (list.isLoading) {
    content = <VehiclesSkeleton />
  } else if (list.isError) {
    content = <VehiclesLoadError onRetry={list.refetch} />
  } else if (list.vehicles.length === 0) {
    content = hasFilters ? (
      <VehiclesNoResults query={query} onClear={clearFilters} />
    ) : (
      <VehiclesEmpty isResident={!canViewAll} canCreate={canCreate} onCreate={openCreate} />
    )
  } else {
    content = (
      <VehicleList
        vehicles={list.vehicles}
        total={list.total}
        selectedId={vehicleId}
        hrefFor={hrefFor}
        now={now}
        gateView={filters.group === 'visits' ? 'visits' : 'all'}
        canViewAll={canViewAll}
        viewerId={viewerId}
        leavingIds={leavingIds}
        hasMore={list.hasMore}
        isFetchingMore={list.isFetchingMore}
        onMore={list.fetchMore}
      />
    )
  }

  let detailContent: ReactNode = null
  if (vehicleId && !detail.isMissing) {
    if (selected) {
      detailContent = (
        <VehiclePanel
          vehicle={selected}
          now={now}
          permissions={permissions}
          viewerId={viewerId}
          onClose={closeDetail}
          onEdit={(vehicle) => updateParams({ [VEHICLE_PARAMS.edit]: vehicle.id })}
          onDelete={setDeleteTarget}
        />
      )
    } else if (detail.isLoading) {
      detailContent = <DetailLoading label={DETAIL_LABEL} onClose={closeDetail} />
    } else if (detail.error) {
      detailContent = <DetailFailure label={DETAIL_LABEL} error={detail.error} onRetry={detail.refetch} onClose={closeDetail} />
    }
  }

  const familyName = user?.family?.name

  return (
    <div className="flex flex-col gap-5 lg:gap-[22px]">
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">
            {canViewAll ? 'Vehículos' : 'Vehículos de mi casa'}
          </h1>
          {canViewAll ? null : (
            <p className="text-sm text-fg-muted">
              {familyName ? `${familyName} · ` : ''}El portón reconoce estas patentes.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 lg:gap-3">
          {canViewAll && isDesktop ? (
            <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="lg:w-80" />
          ) : null}
          {canViewAll && !isDesktop ? (
            <button
              type="button"
              aria-label="Buscar vehículo"
              aria-expanded={searchOpen || search !== ''}
              onClick={() => setSearchOpen((open) => !open)}
              className="flex size-11 items-center justify-center rounded-xl text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
            >
              <MagnifyingGlassIcon aria-hidden="true" className="size-5" />
            </button>
          ) : null}
          {canCreate ? (
            <Button color="brand" aria-label="Registrar vehículo" className={BRAND_BUTTON_FIT} onClick={openCreate}>
              <PlusIcon aria-hidden="true" className="size-[18px]" />
              <span aria-hidden="true" className="lg:hidden">
                Registrar
              </span>
              <span aria-hidden="true" className="max-lg:hidden">
                Registrar vehículo
              </span>
            </Button>
          ) : null}
        </div>
        {canViewAll && !isDesktop && (searchOpen || search !== '') ? (
          <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-full" />
        ) : null}
      </header>

      {canViewAll ? (
        <VehicleFilterBar filters={filters} stats={stats.data} isDesktop={isDesktop} onChange={changeFilters} />
      ) : null}

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3.5">
          {content}
          {canViewAll ? null : <ResidentNote canCreateVisit={hasPermission('visits.create')} />}
        </div>
        {isDesktop ? (
          <div className="w-[440px] shrink-0 self-start lg:sticky lg:top-6">
            {detailContent ?? (
              <div className="flex min-h-[220px] items-center justify-center rounded-[22px] border border-dashed border-border p-6 text-center text-sm text-fg-muted">
                Elige un vehículo para ver su detalle.
              </div>
            )}
          </div>
        ) : (
          detailContent
        )}
      </div>

      <VehicleFormSheet target={formTarget} onClose={closeForm} onSaved={handleSaved} onViewExisting={handleViewExisting} />
      <VehicleDeleteDialog
        vehicle={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={handleDeleted}
        canUpdate={canUpdate}
        canViewAll={canViewAll}
      />
    </div>
  )
}

/** Un visitante no se registra aquí: se registra con una visita. */
function ResidentNote({ canCreateVisit }: { canCreateVisit: boolean }) {
  return (
    <div className="flex items-start gap-2.5 rounded-[14px] bg-surface-2 p-3.5 text-sm text-fg-muted">
      <InformationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
      <p>
        ¿Viene alguien en auto? No lo registres aquí:{' '}
        {canCreateVisit ? (
          <Link
            to="/visits?new=1"
            className="font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            crea una visita
          </Link>
        ) : (
          'crea una visita'
        )}{' '}
        con su patente y el portón le abrirá solo ese día.
      </p>
    </div>
  )
}
