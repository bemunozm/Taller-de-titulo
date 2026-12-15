import { PlusIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { RoleDeletedToast } from '@/components/roles/RoleDeletedToast'
import { RoleFilterBar } from '@/components/roles/RoleFilterBar'
import { RoleFormSheet, type RoleFormMode, type RoleFormTarget } from '@/components/roles/RoleFormSheet'
import { RoleList } from '@/components/roles/RoleList'
import { RolePanel } from '@/components/roles/RolePanel'
import { RoleNotFound, RolePanelSkeleton, RolesLoadError, RolesNoResults, RolesSkeleton } from '@/components/roles/RolesPageStates'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { collectPermissions, groupPermissions } from '@/helpers/permissionCatalog'
import { describeRoleResults, describeRoleTotals } from '@/helpers/roleDisplay'
import {
  countRoles,
  DEFAULT_ROLE_TYPE,
  filterRoles,
  readRoleSearch,
  readRoleType,
  ROLE_PARAMS,
  ROLE_SEARCH_MAX_LENGTH,
  roleTypeChanges,
} from '@/helpers/roleFilters'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useMissingParam } from '@/hooks/useMissingParam'
import { usePermissions } from '@/hooks/usePermissions'
import { useDeletedRoleList, useRoleActions, useRoleList } from '@/hooks/useRoles'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import type { DeletedRoleView, RoleTypeFilter, RoleView } from '@/types/roles'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LABEL = 'Buscar un rol'

interface OpenedFromList {
  roleOpened?: boolean
}

/** Devuelve el foco a la fila del rol que se cerró (la fila ya está pintada cuando corre el temporizador). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/**
 * Roles y permisos. Ver la lista y el detalle exige `roles.read`; crear, editar, duplicar, eliminar y restaurar
 * (y el filtro "Eliminados") son solo del super administrador, igual que en el servidor.
 */
export function RolesView() {
  const { hasPermission } = usePermissions()
  if (!hasPermission('roles.read')) return <Navigate to="/403" replace />
  return <RolesAdminView />
}

/**
 * Una lista de roles con un panel de detalle al lado (en celular, una página completa). Todo el estado vive
 * en la URL: `?role=`, `?type=`, `?q=`, `?new=1`, `?edit=` y `?from=` (duplicar).
 */
function RolesAdminView() {
  const { params, update: updateParams, open: openParams, dismiss: dismissParams, pushed } = useUpdateSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const { isSuperAdmin: canManage, hasPermission } = usePermissions()
  const canOpenUsers = hasPermission('users.read') && hasPermission('users.update')
  const canOpenCameras = hasPermission('cameras.update')

  const active = useRoleList()
  const deleted = useDeletedRoleList(canManage)

  // --- Filtros y búsqueda ---
  // "Eliminados" y el filtro por tipo son del super administrador: el servidor rechaza los eliminados a los demás.
  const urlType = readRoleType(params)
  const type: RoleTypeFilter = canManage ? urlType : DEFAULT_ROLE_TYPE
  const urlSearch = readRoleSearch(params)
  const [search, setSearch] = useState(urlSearch)
  const syncedSearchRef = useRef(urlSearch)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, ROLE_SEARCH_MAX_LENGTH), SEARCH_DEBOUNCE_MS)

  // URL -> campo (atrás del navegador, "Limpiar"); campo -> URL (al escribir, con pausa).
  useEffect(() => {
    if (urlSearch !== syncedSearchRef.current) {
      syncedSearchRef.current = urlSearch
      setSearch(urlSearch)
    }
  }, [urlSearch])
  useEffect(() => {
    if (debouncedSearch !== syncedSearchRef.current) {
      syncedSearchRef.current = debouncedSearch
      updateParams({ [ROLE_PARAMS.search]: debouncedSearch || null })
    }
  }, [debouncedSearch, updateParams])

  // --- URL ---
  const roleId = params.get(ROLE_PARAMS.role)
  const editId = params.get(ROLE_PARAMS.edit)
  const fromId = params.get(ROLE_PARAMS.from)
  const wantsCreate = params.get(ROLE_PARAMS.create) === '1' || fromId !== null
  const openedFromList = (location.state as OpenedFromList | null)?.roleOpened === true

  const hrefFor = (id: string) => {
    const next = new URLSearchParams(params)
    next.set(ROLE_PARAMS.role, id)
    next.delete(ROLE_PARAMS.edit)
    next.delete(ROLE_PARAMS.create)
    next.delete(ROLE_PARAMS.from)
    return `?${next.toString()}`
  }

  const changeType = (next: RoleTypeFilter) => updateParams({ ...roleTypeChanges(next), [ROLE_PARAMS.role]: null })
  const clearFilters = () => {
    setSearch('')
    syncedSearchRef.current = ''
    updateParams({ ...roleTypeChanges(DEFAULT_ROLE_TYPE), [ROLE_PARAMS.search]: null })
  }

  // --- Lo que se ve ---
  const source: ReadonlyArray<RoleView> = type === 'deleted' ? deleted.roles : active.roles
  const visible = useMemo(() => filterRoles(source, type, debouncedSearch), [source, type, debouncedSearch])
  const counts = countRoles(active.roles, deleted.isLoaded ? deleted.roles.length : undefined)
  // Con una búsqueda o un tipo elegido, la línea dice cuántos roles quedaron; si no, los totales.
  const isNarrowed = debouncedSearch !== '' || type !== DEFAULT_ROLE_TYPE
  const summaryText = active.isLoading || active.isError ? '' : isNarrowed ? describeRoleResults(visible.length) : describeRoleTotals(counts)

  // El panel mide contra todo lo que existe: la unión de los permisos de los roles (el Super Administrador los tiene todos).
  const catalog = useMemo(() => collectPermissions(active.roles), [active.roles])
  const groups = useMemo(() => groupPermissions(catalog), [catalog])

  // --- Detalle ---
  const selected: RoleView | DeletedRoleView | undefined = roleId
    ? (active.roles.find((role) => role.id === roleId) ?? deleted.roles.find((role) => role.id === roleId))
    : undefined
  const waiting = active.isLoading || deleted.isLoading
  const isMissing = roleId !== null && selected === undefined && !waiting && !active.isError

  // Un `?role=` que no existe, o que ya se eliminó y no se puede ver, se avisa y se quita de la URL.
  const clearRole = useCallback(() => updateParams({ [ROLE_PARAMS.role]: null }), [updateParams])
  const missing = useMissingParam(roleId, isMissing, clearRole)

  const closeDetail = () => {
    const closing = roleId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: así "atrás" del navegador y "Volver"
    // del celular hacen lo mismo y no quedan entradas repetidas. Con un enlace directo no hay a dónde volver.
    if (openedFromList) navigate(-1)
    else updateParams({ [ROLE_PARAMS.role]: null })
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Formulario ---
  const editRole = editId ? active.roles.find((role) => role.id === editId) : undefined
  const baseRole = fromId ? active.roles.find((role) => role.id === fromId) : undefined
  const rolesReady = !active.isLoading && !active.isError
  const editRoleId = editRole?.id
  const baseRoleId = baseRole?.id
  // El formulario necesita un destino estable: un refetch de la lista no debe reiniciarlo mientras se escribe.
  const formTarget = useMemo<RoleFormTarget | null>(() => {
    if (!canManage || !rolesReady) return null
    if (editRole && !editRole.isSystem) return { mode: 'edit', role: editRole }
    if (wantsCreate && !editId && (!fromId || baseRole)) return { mode: 'create', base: baseRole }
    return null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage, rolesReady, editRoleId, wantsCreate, editId, fromId, baseRoleId])

  // Un `?edit=` o `?from=` sin permiso, a un rol que no existe o a uno de sistema (que no se edita) avisa y se limpia.
  useEffect(() => {
    if (!editId && !wantsCreate) return
    if (!canManage) {
      updateParams({ [ROLE_PARAMS.create]: null, [ROLE_PARAMS.edit]: null, [ROLE_PARAMS.from]: null })
      return
    }
    if (!rolesReady) return
    if (editId && !editRole) {
      toast.info('No encontramos ese rol.')
      updateParams({ [ROLE_PARAMS.edit]: null })
    } else if (editRole?.isSystem) {
      toast.info('Los roles de sistema no se modifican.')
      updateParams({ [ROLE_PARAMS.edit]: null })
    } else if (!editId && fromId && !baseRole) {
      toast.info('No encontramos el rol que querías duplicar.')
      updateParams({ [ROLE_PARAMS.create]: null, [ROLE_PARAMS.from]: null })
    }
  }, [canManage, rolesReady, editId, editRole, fromId, baseRole, wantsCreate, updateParams])

  // Abrir un formulario apila una entrada del historial: "Atrás" lo cierra en vez de salir de la pantalla.
  const closeForm = () => dismissParams({ [ROLE_PARAMS.create]: null, [ROLE_PARAMS.edit]: null, [ROLE_PARAMS.from]: null })
  const openCreate = () => openParams({ [ROLE_PARAMS.create]: '1', [ROLE_PARAMS.edit]: null, [ROLE_PARAMS.from]: null })
  const openEdit = (role: RoleView) => openParams({ [ROLE_PARAMS.edit]: role.id, [ROLE_PARAMS.create]: null, [ROLE_PARAMS.from]: null })
  const openDuplicate = (role: RoleView) => openParams({ [ROLE_PARAMS.from]: role.id, [ROLE_PARAMS.create]: null, [ROLE_PARAMS.edit]: null })

  const handleSaved = (role: RoleView, mode: RoleFormMode) => {
    if (mode === 'edit' && pushed) {
      // El rol ya estaba elegido al abrir el formulario: cerrarlo vuelve ahí.
      dismissParams({ [ROLE_PARAMS.edit]: null })
      return
    }
    // La entrada del formulario pasa a ser la del detalle: cerrarlo vuelve a la lista.
    updateParams(
      { [ROLE_PARAMS.create]: null, [ROLE_PARAMS.edit]: null, [ROLE_PARAMS.from]: null, [ROLE_PARAMS.role]: role.id, ...roleTypeChanges(DEFAULT_ROLE_TYPE) },
      { state: pushed ? ({ roleOpened: true } satisfies OpenedFromList) : undefined },
    )
  }

  // --- Eliminar y restaurar ---
  const actions = useRoleActions({
    onDeleted: (role) => {
      toast.success(({ closeToast }) => (
        <RoleDeletedToast name={role.name} closeToast={closeToast} onUndo={() => actions.restore.mutate(role)} />
      ))
      closeDetail()
    },
    onRestored: (role) => {
      toast.success(`${role.name} volvió a la lista.`)
      updateParams({ [ROLE_PARAMS.role]: role.id, ...roleTypeChanges(DEFAULT_ROLE_TYPE) })
    },
    // Los conteos pudieron cambiar desde que se abrió el panel: el servidor manda y la lista se refresca sola.
    onInUse: (error) => toast.error(error.message),
    onError: (message) => toast.error(message),
  })

  // --- Contenido ---
  let content: ReactNode
  if (missing.missing || isMissing) {
    content = <RoleNotFound onBack={missing.dismiss} />
  } else if (active.isLoading || (type === 'deleted' && deleted.isLoading)) {
    content = <RolesSkeleton />
  } else if (active.isError) {
    content = <RolesLoadError onRetry={active.refetch} />
  } else if (type === 'deleted' && deleted.isError) {
    content = <RolesLoadError onRetry={deleted.refetch} />
  } else if (visible.length === 0) {
    content = <RolesNoResults query={debouncedSearch} type={type} onClear={clearFilters} />
  } else {
    content = <RoleList roles={visible} total={catalog.length} selectedId={roleId} hrefFor={hrefFor} />
  }

  let detailContent: ReactNode = null
  if (roleId && !isMissing) {
    if (selected) {
      detailContent = (
        <RolePanel
          role={selected}
          groups={groups}
          total={catalog.length}
          canManage={canManage}
          canOpenUsers={canOpenUsers}
          canOpenCameras={canOpenCameras}
          actions={actions}
          onClose={closeDetail}
          onEdit={openEdit}
          onDuplicate={openDuplicate}
        />
      )
    } else if (waiting && isDesktop) {
      detailContent = <RolePanelSkeleton />
    }
  }

  return (
    <div className="flex flex-col">
      <ModuleHeader
        title="Roles y permisos"
        subtitle="Qué puede hacer cada persona según su rol."
        actions={
          <>
            <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-full lg:w-80" />
            {canManage ? (
              <Button color="brand" aria-label="Nuevo rol" className={BRAND_BUTTON_FIT} onClick={openCreate}>
                <PlusIcon aria-hidden="true" className="size-[18px]" />
                <span aria-hidden="true">Nuevo rol</span>
              </Button>
            ) : null}
          </>
        }
      />

      <p aria-live="polite" className="-mt-2 mb-4 min-h-5 text-sm text-fg-muted">
        {summaryText}
      </p>

      {canManage ? (
        <div className="mb-5 lg:mb-6">
          <RoleFilterBar type={type} counts={counts} onChange={changeType} />
        </div>
      ) : null}

      <ListDetailLayout list={content} detail={detailContent} placeholder="Elige un rol para ver qué puede hacer." isDesktop={isDesktop} />

      <RoleFormSheet target={formTarget} roles={active.roles} onClose={closeForm} onSaved={handleSaved} />
    </div>
  )
}

