import { MagnifyingGlassIcon, PlusIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { FamilyDeleteDialog } from '@/components/families/FamilyDeleteDialog'
import { FamilyFilterBar } from '@/components/families/FamilyFilterBar'
import { FamilyFormSheet, type FamilyFormMode, type FamilyFormTarget } from '@/components/families/FamilyFormSheet'
import { FamilyList } from '@/components/families/FamilyList'
import { FamilyPanel } from '@/components/families/FamilyPanel'
import { HouseholdInvitationsSection } from '@/components/families/HouseholdInvitationsSection'
import {
  FamiliesEmpty,
  FamiliesLoadError,
  FamiliesNoResults,
  FamiliesSkeleton,
  FamilyNotFound,
} from '@/components/families/FamiliesPageStates'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { DetailFailure, DetailLoading } from '@/components/traceability/DetailStates'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { Button } from '@/components/ui/Button'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { familyMemberCount } from '@/helpers/familyDisplay'
import { isUuid } from '@/helpers/householdIds'
import {
  DEFAULT_FAMILY_STATUS,
  FAMILY_PARAMS,
  FAMILY_SEARCH_MAX_LENGTH,
  familyStatusChanges,
  hasActiveFamilyFilters,
  readFamilySearch,
  readFamilyStatus,
  toFamilyListParams,
} from '@/helpers/familyFilters'
import {
  INVITATION_PARAMS,
  REQUESTS_SECTION,
  isRequestsSection,
  readInvitationStatus,
  type InvitationStatusFilter,
} from '@/helpers/invitationFilters'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useFamilyDetail, useFamilyList } from '@/hooks/useFamilyList'
import { useFamilyPermissions } from '@/hooks/useFamilyPermissions'
import { usePendingInvitationCount } from '@/hooks/useHouseholdInvitations'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useMissingParam } from '@/hooks/useMissingParam'
import { usePermissions } from '@/hooks/usePermissions'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import type { Family, FamilyDetail, FamilyListItem, FamilyStatus } from '@/types/index'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LABEL = 'Buscar por nombre, unidad o persona'
const MISSING_MESSAGE = 'No encontramos esa familia.'
const DETAIL_LABEL = 'Detalle de la familia'

type FamiliesSection = 'families' | 'requests'

interface OpenedFromList {
  familyOpened?: boolean
}

/** Devuelve el foco a la fila de la familia que se cerró (la fila ya está pintada cuando corre el temporizador). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/**
 * Familias del condominio: una lista que responde quién vive en cada unidad y cuántas personas son, con un
 * panel al lado donde se manejan sus miembros, el conserje digital y la unidad (en celular, una página
 * completa). Quien no ve todo el condominio (un residente) ve solo su familia. Todo el estado vive en la URL:
 * `?family=`, `?status=`, `?q=`, `?new=1` (con `?unit=`) y `?edit=`.
 */
export function FamiliesView() {
  const { params, update: updateParams, open: openParams, dismiss: dismissParams, pushed } = useUpdateSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const permissions = useFamilyPermissions()
  const { canCreate, canUpdate, canDelete, canViewAll } = permissions

  // --- Sección "Solicitudes" (aprobar o rechazar las invitaciones de los titulares): exige `users.create` ---
  const { hasPermission } = usePermissions()
  const canReviewInvitations = hasPermission('users.create')
  const pendingInvitations = usePendingInvitationCount(canReviewInvitations)
  const requestsOpen = canReviewInvitations && isRequestsSection(params)
  // El aviso de una solicitud nueva puede llegar a quien no tiene `users.create`: se le dice por qué no ve nada.
  const requestsLinkedWithoutPermission = !canReviewInvitations && isRequestsSection(params)
  const invitationStatus = readInvitationStatus(params)
  const highlightedInvitation = params.get(INVITATION_PARAMS.invitation)

  // --- Filtros y búsqueda ---
  // Sin ver todo el condominio no hay filtros ni búsqueda: el servidor solo entrega la propia familia.
  // "Eliminadas" solo la ve quien puede eliminar y restaurar: el servidor rechaza ese estado a los demás.
  const urlStatus = readFamilyStatus(params)
  const status: FamilyStatus = canViewAll && (canDelete || urlStatus !== 'deleted') ? urlStatus : DEFAULT_FAMILY_STATUS
  const urlSearch = readFamilySearch(params).trim()
  const [search, setSearch] = useState(urlSearch)
  const syncedSearchRef = useRef(urlSearch)
  const [searchOpen, setSearchOpen] = useState(false)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, FAMILY_SEARCH_MAX_LENGTH), SEARCH_DEBOUNCE_MS)
  const query = canViewAll ? debouncedSearch : ''
  const hasFilters = hasActiveFamilyFilters(status, query)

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
      updateParams({ [FAMILY_PARAMS.search]: debouncedSearch || null })
    }
  }, [debouncedSearch, updateParams])

  const listParams = useMemo(() => toFamilyListParams(status, query), [status, query])
  const list = useFamilyList(listParams)

  // --- URL ---
  const urlFamilyId = params.get(FAMILY_PARAMS.family)
  // El residente tiene una sola familia: en PC ya se muestra abierta.
  const soleFamily = !canViewAll && isDesktop && list.families.length === 1 ? list.families[0] : undefined
  const familyId = urlFamilyId ?? soleFamily?.id ?? null
  const showingSoleFamily = urlFamilyId === null && soleFamily !== undefined
  const editId = params.get(FAMILY_PARAMS.edit)
  const wantsCreate = params.get(FAMILY_PARAMS.create) === '1'
  const rawPrefillUnitId = params.get(FAMILY_PARAMS.unit)
  // Un `?unit=` que no es un UUID se ignora: el formulario se abre sin unidad.
  const prefillUnitId = isUuid(rawPrefillUnitId) ? rawPrefillUnitId : null
  const openedFromList = (location.state as OpenedFromList | null)?.familyOpened === true

  const hrefFor = (id: string) => {
    const next = new URLSearchParams(params)
    next.set(FAMILY_PARAMS.family, id)
    next.delete(FAMILY_PARAMS.edit)
    return `?${next.toString()}`
  }

  const changeSection = (next: FamiliesSection) =>
    updateParams({
      [INVITATION_PARAMS.section]: next === 'requests' ? REQUESTS_SECTION : null,
      [INVITATION_PARAMS.invitation]: null,
      [INVITATION_PARAMS.status]: null,
      [FAMILY_PARAMS.family]: null,
    })
  const changeInvitationStatus = (next: InvitationStatusFilter) =>
    updateParams({
      [INVITATION_PARAMS.status]: next === 'pending' ? null : next,
      [INVITATION_PARAMS.section]: REQUESTS_SECTION,
      [INVITATION_PARAMS.invitation]: null,
    })
  const selectInvitation = (id: string | null) =>
    updateParams({ [INVITATION_PARAMS.invitation]: id, [INVITATION_PARAMS.section]: REQUESTS_SECTION })

  const changeStatus = (next: FamilyStatus) => updateParams({ ...familyStatusChanges(next), [FAMILY_PARAMS.family]: null })
  const clearFilters = () => {
    setSearch('')
    syncedSearchRef.current = ''
    updateParams({ ...familyStatusChanges(DEFAULT_FAMILY_STATUS), [FAMILY_PARAMS.search]: null })
  }

  // --- Detalle ---
  const listItem = list.families.find((family) => family.id === familyId)
  const detail = useFamilyDetail(familyId, listItem)
  const selected = detail.family

  // Un `?family=` que no existe, que no es un UUID o que no está a la vista se avisa y se quita de la URL.
  const clearFamily = useCallback(() => updateParams({ [FAMILY_PARAMS.family]: null }), [updateParams])
  const missing = useMissingParam(urlFamilyId, detail.isMissing, clearFamily)

  const closeDetail = () => {
    const closing = familyId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: así "atrás" del navegador y "Volver"
    // del celular hacen lo mismo y no quedan entradas repetidas. Con un enlace directo no hay a dónde volver.
    if (openedFromList) navigate(-1)
    else updateParams({ [FAMILY_PARAMS.family]: null })
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Formulario ---
  const editListItem = list.families.find((family) => family.id === editId)
  const editDetail = useFamilyDetail(editId, editListItem)
  const editFamily = editDetail.family
  const editFamilyId = editFamily?.id
  // El formulario necesita un destino estable: un refetch del detalle no debe reiniciarlo mientras se escribe.
  const formTarget = useMemo<FamilyFormTarget | null>(() => {
    if (canUpdate && editFamily) return { mode: 'edit', family: editFamily }
    if (wantsCreate && canCreate) return { mode: 'create', unitId: prefillUnitId ?? undefined }
    return null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUpdate, canCreate, wantsCreate, prefillUnitId, editFamilyId])

  // Un `?edit=` a una familia que no existe avisa y limpia el parámetro.
  useEffect(() => {
    if (editId && editDetail.isMissing) {
      toast.info(MISSING_MESSAGE)
      updateParams({ [FAMILY_PARAMS.edit]: null })
    }
  }, [editId, editDetail.isMissing, updateParams])

  // Abrir el formulario apila una entrada del historial: "Atrás" lo cierra en vez de salir de la pantalla.
  const closeForm = () => dismissParams({ [FAMILY_PARAMS.create]: null, [FAMILY_PARAMS.unit]: null, [FAMILY_PARAMS.edit]: null })
  const openCreate = () => openParams({ [FAMILY_PARAMS.create]: '1', [FAMILY_PARAMS.unit]: null, [FAMILY_PARAMS.edit]: null })

  const handleSaved = (family: Family, mode: FamilyFormMode) => {
    if (mode === 'create') {
      // La entrada del formulario pasa a ser la del detalle: cerrarlo vuelve a la lista.
      updateParams(
        { [FAMILY_PARAMS.create]: null, [FAMILY_PARAMS.unit]: null, [FAMILY_PARAMS.family]: family.id },
        { state: pushed ? ({ familyOpened: true } satisfies OpenedFromList) : undefined },
      )
    } else {
      dismissParams({ [FAMILY_PARAMS.edit]: null })
    }
  }

  // --- Eliminar ---
  const [deleteTarget, setDeleteTarget] = useState<FamilyListItem | FamilyDetail | null>(null)
  const deleteDetail = deleteTarget && deleteTarget.id === familyId ? detail.detail : undefined

  // --- Contenido ---
  let content: ReactNode
  if (missing.missing || (urlFamilyId && detail.isMissing)) {
    content = <FamilyNotFound onBack={missing.dismiss} />
  } else if (list.isLoading) {
    content = <FamiliesSkeleton />
  } else if (list.isError) {
    content = <FamiliesLoadError onRetry={list.refetch} />
  } else if (list.families.length === 0) {
    content = hasFilters ? (
      <FamiliesNoResults query={query} status={status} onClear={clearFilters} />
    ) : (
      <FamiliesEmpty canCreate={canCreate} onCreate={openCreate} />
    )
  } else {
    content = (
      <FamilyList
        families={list.families}
        total={list.total}
        selectedId={familyId}
        hrefFor={hrefFor}
        hasMore={list.hasMore}
        isFetchingMore={list.isFetchingMore}
        onMore={list.fetchMore}
      />
    )
  }

  let detailContent: ReactNode = null
  if (familyId && !detail.isMissing) {
    if (selected) {
      detailContent = (
        <FamilyPanel
          family={selected}
          detail={detail.detail}
          permissions={permissions}
          onClose={showingSoleFamily ? undefined : closeDetail}
          autoFocus={!showingSoleFamily}
          onEdit={(family) => openParams({ [FAMILY_PARAMS.edit]: family.id, [FAMILY_PARAMS.create]: null })}
          onDelete={setDeleteTarget}
        />
      )
    } else if (detail.isLoading) {
      detailContent = <DetailLoading label={DETAIL_LABEL} onClose={closeDetail} />
    } else if (detail.error) {
      detailContent = <DetailFailure label={DETAIL_LABEL} error={detail.error} onRetry={detail.refetch} onClose={closeDetail} />
    }
  }

  const searchVisible = isDesktop || searchOpen || search !== ''

  const sectionOptions: SegmentedControlOption<FamiliesSection>[] = [
    { value: 'families', label: 'Familias' },
    {
      value: 'requests',
      label: 'Solicitudes',
      badge: pendingInvitations,
      badgeLabel: pendingInvitations === 1 ? '1 pendiente' : `${pendingInvitations ?? 0} pendientes`,
    },
  ]

  return (
    <div className="flex flex-col">
      <ModuleHeader
        title={canViewAll ? 'Familias' : 'Mi familia'}
        crumb="Familias"
        actions={
          requestsOpen ? undefined : (
          <>
            {canViewAll ? (
              isDesktop ? (
                <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-80" />
              ) : (
                <button
                  type="button"
                  aria-label="Buscar familia"
                  aria-expanded={searchVisible}
                  onClick={() => setSearchOpen((open) => !open)}
                  className="flex size-11 items-center justify-center rounded-xl text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
                >
                  <MagnifyingGlassIcon aria-hidden="true" className="size-5" />
                </button>
              )
            ) : null}
            {canCreate ? (
              <Button color="brand" aria-label="Nueva familia" className={BRAND_BUTTON_FIT} onClick={openCreate}>
                <PlusIcon aria-hidden="true" className="size-[18px]" />
                <span aria-hidden="true" className="lg:hidden">
                  Nueva
                </span>
                <span aria-hidden="true" className="max-lg:hidden">
                  Nueva familia
                </span>
              </Button>
            ) : null}
            {canViewAll && !isDesktop && searchVisible ? (
              <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-full" />
            ) : null}
          </>
          )
        }
      />

      {canReviewInvitations ? (
        <div className="mb-5 lg:mb-6">
          <SegmentedControl<FamiliesSection>
            aria-label="Sección de familias"
            options={sectionOptions}
            value={requestsOpen ? 'requests' : 'families'}
            onChange={changeSection}
          />
        </div>
      ) : null}

      {requestsLinkedWithoutPermission ? (
        <p role="status" className="mb-5 rounded-xl bg-surface-2 px-3.5 py-3 text-sm leading-snug text-fg-muted lg:mb-6">
          No tienes permiso para revisar solicitudes. Pídele a otra persona de la administración que la apruebe o la rechace.
        </p>
      ) : null}

      {requestsOpen ? (
        <HouseholdInvitationsSection
          status={invitationStatus}
          onStatusChange={changeInvitationStatus}
          highlightId={highlightedInvitation}
          onSelect={selectInvitation}
          pendingCount={pendingInvitations}
        />
      ) : (
        <>
          {canViewAll ? (
            <div className="mb-5 lg:mb-6">
              <FamilyFilterBar status={status} counts={list.counts} canSeeDeleted={canDelete} onChange={changeStatus} />
            </div>
          ) : null}

          <ListDetailLayout list={content} detail={detailContent} placeholder="Elige una familia para ver su detalle." isDesktop={isDesktop} />
        </>
      )}

      <FamilyFormSheet target={formTarget} onClose={closeForm} onSaved={handleSaved} />
      <FamilyDeleteDialog
        family={deleteTarget}
        memberCount={deleteTarget ? familyMemberCount(deleteTarget, deleteDetail) : 0}
        onClose={() => setDeleteTarget(null)}
        canUpdate={canUpdate}
      />
    </div>
  )
}
