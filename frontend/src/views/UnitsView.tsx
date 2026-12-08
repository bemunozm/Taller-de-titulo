import { MagnifyingGlassIcon, PlusIcon, Squares2X2Icon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { DetailFailure, DetailLoading } from '@/components/traceability/DetailStates'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { Button } from '@/components/ui/Button'
import { AssignFamilySheet } from '@/components/units/AssignFamilySheet'
import { BulkUnitsSheet } from '@/components/units/BulkUnitsSheet'
import { UnitFilterBar } from '@/components/units/UnitFilterBar'
import { UnitFormSheet, type UnitFormMode, type UnitFormTarget } from '@/components/units/UnitFormSheet'
import { UnitList } from '@/components/units/UnitList'
import { UnitPanel } from '@/components/units/UnitPanel'
import { UnitNotFound, UnitsEmpty, UnitsLoadError, UnitsNoResults, UnitsSkeleton } from '@/components/units/UnitsPageStates'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import {
  DEFAULT_UNIT_STATUS,
  hasActiveUnitFilters,
  readUnitSearch,
  readUnitStatus,
  toUnitListParams,
  UNIT_PARAMS,
  UNIT_SEARCH_MAX_LENGTH,
  unitStatusChanges,
} from '@/helpers/unitFilters'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useFamilyPermissions } from '@/hooks/useFamilyPermissions'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useMissingParam } from '@/hooks/useMissingParam'
import { useUnitDetail, useUnitList } from '@/hooks/useUnitList'
import { useUnitPermissions } from '@/hooks/useUnitPermissions'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import type { Unit, UnitListItem, UnitStatus } from '@/types/index'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LABEL = 'Buscar por número, bloque o familia'
const MISSING_MESSAGE = 'No encontramos esa unidad.'
const DETAIL_LABEL = 'Detalle de la unidad'

interface OpenedFromList {
  unitOpened?: boolean
}

/** Devuelve el foco a la fila de la unidad que se cerró (la fila ya está pintada cuando corre el temporizador). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/**
 * Unidades del condominio. Quien no ve todo el condominio (un residente) no tiene esta vista de
 * administración: el servidor solo le entrega su propia unidad.
 */
export function UnitsView() {
  const { canViewAll } = useUnitPermissions()
  if (!canViewAll) return <Navigate to="/403" replace />
  return <UnitsAdminView />
}

/**
 * Una lista que responde quién vive en cada unidad, con un panel de detalle al lado (en celular, una
 * página completa). Todo el estado vive en la URL: `?unit=`, `?status=`, `?q=`, `?new=1`, `?edit=` y `?bulk=1`.
 */
function UnitsAdminView() {
  const { params, update: updateParams, open: openParams, dismiss: dismissParams, pushed } = useUpdateSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const permissions = useUnitPermissions()
  const familyPermissions = useFamilyPermissions()
  const { canCreate, canUpdate, canDelete } = permissions

  // --- Filtros y búsqueda ---
  // "Eliminadas" solo la ve quien puede eliminar y restaurar: el servidor rechaza ese estado a los demás.
  const urlStatus = readUnitStatus(params)
  const status: UnitStatus = canDelete || urlStatus !== 'deleted' ? urlStatus : DEFAULT_UNIT_STATUS
  const urlSearch = readUnitSearch(params).trim()
  const [search, setSearch] = useState(urlSearch)
  const syncedSearchRef = useRef(urlSearch)
  const [searchOpen, setSearchOpen] = useState(false)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, UNIT_SEARCH_MAX_LENGTH), SEARCH_DEBOUNCE_MS)
  const hasFilters = hasActiveUnitFilters(status, debouncedSearch)

  // URL -> campo (atrás del navegador, "Limpiar"); campo -> URL (al escribir, con pausa). Así un enlace o
  // recargar dejan la búsqueda como estaba.
  useEffect(() => {
    if (urlSearch !== syncedSearchRef.current) {
      syncedSearchRef.current = urlSearch
      setSearch(urlSearch)
    }
  }, [urlSearch])
  useEffect(() => {
    if (debouncedSearch !== syncedSearchRef.current) {
      syncedSearchRef.current = debouncedSearch
      updateParams({ [UNIT_PARAMS.search]: debouncedSearch || null })
    }
  }, [debouncedSearch, updateParams])

  const listParams = useMemo(() => toUnitListParams(status, debouncedSearch), [status, debouncedSearch])
  const list = useUnitList(listParams)

  // --- URL ---
  const unitId = params.get(UNIT_PARAMS.unit)
  const editId = params.get(UNIT_PARAMS.edit)
  const wantsCreate = params.get(UNIT_PARAMS.create) === '1'
  const wantsBulk = params.get(UNIT_PARAMS.bulk) === '1'
  const openedFromList = (location.state as OpenedFromList | null)?.unitOpened === true

  const hrefFor = (id: string) => {
    const next = new URLSearchParams(params)
    next.set(UNIT_PARAMS.unit, id)
    next.delete(UNIT_PARAMS.edit)
    return `?${next.toString()}`
  }

  const changeStatus = (next: UnitStatus) => updateParams({ ...unitStatusChanges(next), [UNIT_PARAMS.unit]: null })
  const clearFilters = () => {
    setSearch('')
    syncedSearchRef.current = ''
    updateParams({ ...unitStatusChanges(DEFAULT_UNIT_STATUS), [UNIT_PARAMS.search]: null })
  }

  // --- Detalle ---
  const listItem = list.units.find((unit) => unit.id === unitId)
  const detail = useUnitDetail(unitId, listItem)
  const selected = detail.unit

  // Un `?unit=` que no existe, que no es un UUID o que no está a la vista se avisa y se quita de la URL.
  const clearUnit = useCallback(() => updateParams({ [UNIT_PARAMS.unit]: null }), [updateParams])
  const missing = useMissingParam(unitId, detail.isMissing, clearUnit)

  const closeDetail = () => {
    const closing = unitId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: así "atrás" del navegador y "Volver"
    // del celular hacen lo mismo y no quedan entradas repetidas. Con un enlace directo no hay a dónde volver.
    if (openedFromList) navigate(-1)
    else updateParams({ [UNIT_PARAMS.unit]: null })
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Formulario ---
  const editListItem = list.units.find((unit) => unit.id === editId)
  const editDetail = useUnitDetail(editId, editListItem)
  const editUnit = editDetail.unit
  const editUnitId = editUnit?.id
  // El formulario necesita un destino estable: un refetch del detalle no debe reiniciarlo mientras se escribe.
  const formTarget = useMemo<UnitFormTarget | null>(() => {
    if (canUpdate && editUnit) return { mode: 'edit', unit: editUnit }
    if (wantsCreate && canCreate) return { mode: 'create' }
    return null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUpdate, canCreate, wantsCreate, editUnitId])

  // Un `?edit=` a una unidad que no existe, o sin permiso para editar, avisa y limpia el parámetro.
  useEffect(() => {
    if (editId && editDetail.isMissing) {
      toast.info(MISSING_MESSAGE)
      updateParams({ [UNIT_PARAMS.edit]: null })
    }
  }, [editId, editDetail.isMissing, updateParams])

  // Abrir un formulario apila una entrada del historial: "Atrás" lo cierra en vez de salir de la pantalla.
  const closeForm = () => dismissParams({ [UNIT_PARAMS.create]: null, [UNIT_PARAMS.edit]: null })
  const openCreate = () => openParams({ [UNIT_PARAMS.create]: '1', [UNIT_PARAMS.edit]: null })
  const openBulk = () => openParams({ [UNIT_PARAMS.bulk]: '1' })
  const closeBulk = () => dismissParams({ [UNIT_PARAMS.bulk]: null })

  const handleSaved = (unit: Unit, mode: UnitFormMode) => {
    if (mode === 'create') {
      // La entrada del formulario pasa a ser la del detalle: cerrarlo vuelve a la lista.
      updateParams(
        { [UNIT_PARAMS.create]: null, [UNIT_PARAMS.unit]: unit.id },
        { state: pushed ? ({ unitOpened: true } satisfies OpenedFromList) : undefined },
      )
    } else {
      dismissParams({ [UNIT_PARAMS.edit]: null })
    }
  }

  const handleViewExisting = (id: string) =>
    updateParams(
      { [UNIT_PARAMS.create]: null, [UNIT_PARAMS.edit]: null, [UNIT_PARAMS.unit]: id },
      { state: pushed ? ({ unitOpened: true } satisfies OpenedFromList) : undefined },
    )

  // --- Asignar una familia ---
  const [assignTarget, setAssignTarget] = useState<UnitListItem | null>(null)

  // --- Contenido ---
  let content: ReactNode
  if (missing.missing || (unitId && detail.isMissing)) {
    content = <UnitNotFound onBack={missing.dismiss} />
  } else if (list.isLoading) {
    content = <UnitsSkeleton />
  } else if (list.isError) {
    content = <UnitsLoadError onRetry={list.refetch} />
  } else if (list.units.length === 0) {
    content = hasFilters ? (
      <UnitsNoResults query={debouncedSearch} status={status} onClear={clearFilters} />
    ) : (
      <UnitsEmpty canCreate={canCreate} onCreateMany={openBulk} />
    )
  } else {
    content = (
      <UnitList
        units={list.units}
        total={list.total}
        selectedId={unitId}
        hrefFor={hrefFor}
        hasMore={list.hasMore}
        isFetchingMore={list.isFetchingMore}
        onMore={list.fetchMore}
      />
    )
  }

  let detailContent: ReactNode = null
  if (unitId && !detail.isMissing) {
    if (selected) {
      detailContent = (
        <UnitPanel
          unit={selected}
          detail={detail.detail}
          permissions={permissions}
          familyPermissions={familyPermissions}
          onClose={closeDetail}
          onEdit={(unit) => openParams({ [UNIT_PARAMS.edit]: unit.id, [UNIT_PARAMS.create]: null })}
          onAssignFamily={setAssignTarget}
        />
      )
    } else if (detail.isLoading) {
      detailContent = <DetailLoading label={DETAIL_LABEL} onClose={closeDetail} />
    } else if (detail.error) {
      detailContent = <DetailFailure label={DETAIL_LABEL} error={detail.error} onRetry={detail.refetch} onClose={closeDetail} />
    }
  }

  const searchVisible = isDesktop || searchOpen || search !== ''

  return (
    <div className="flex flex-col">
      <ModuleHeader
        title="Unidades"
        actions={
          <>
            {isDesktop ? (
              <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-80" />
            ) : (
              <button
                type="button"
                aria-label="Buscar unidad"
                aria-expanded={searchVisible}
                onClick={() => setSearchOpen((open) => !open)}
                className="flex size-11 items-center justify-center rounded-xl text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <MagnifyingGlassIcon aria-hidden="true" className="size-5" />
              </button>
            )}
            {canCreate ? (
              <>
                <button
                  type="button"
                  aria-label="Crear varias unidades"
                  onClick={openBulk}
                  className="inline-flex size-11 items-center justify-center rounded-xl border border-border bg-surface text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100 lg:w-auto lg:gap-2 lg:px-4 lg:text-sm lg:font-semibold"
                >
                  <Squares2X2Icon aria-hidden="true" className="size-[18px]" />
                  <span aria-hidden="true" className="max-lg:hidden">
                    Crear varias
                  </span>
                </button>
                <Button color="brand" aria-label="Nueva unidad" className={BRAND_BUTTON_FIT} onClick={openCreate}>
                  <PlusIcon aria-hidden="true" className="size-[18px]" />
                  <span aria-hidden="true" className="lg:hidden">
                    Nueva
                  </span>
                  <span aria-hidden="true" className="max-lg:hidden">
                    Nueva unidad
                  </span>
                </Button>
              </>
            ) : null}
            {!isDesktop && searchVisible ? (
              <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-full" />
            ) : null}
          </>
        }
      />

      <div className="mb-5 lg:mb-6">
        <UnitFilterBar status={status} counts={list.counts} canSeeDeleted={canDelete} onChange={changeStatus} />
      </div>

      <ListDetailLayout list={content} detail={detailContent} placeholder="Elige una unidad para ver su detalle." isDesktop={isDesktop} />

      <UnitFormSheet target={formTarget} onClose={closeForm} onSaved={handleSaved} onViewExisting={handleViewExisting} />
      <BulkUnitsSheet open={wantsBulk && canCreate} onClose={closeBulk} />
      <AssignFamilySheet unit={assignTarget} onClose={() => setAssignTarget(null)} />
    </div>
  )
}
