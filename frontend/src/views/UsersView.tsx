import { MagnifyingGlassIcon, PlusIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { DetailFailure, DetailLoading } from '@/components/traceability/DetailStates'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { Button } from '@/components/ui/Button'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { BiometricUsersList } from '@/components/biometrics/BiometricUsersList'
import { UserDisableSheet, UserEraseSheet } from '@/components/users/UserAccountSheets'
import { UserFilterBar } from '@/components/users/UserFilterBar'
import { UserFormSheet, type UserFormMode, type UserFormTarget } from '@/components/users/UserFormSheet'
import { UserList } from '@/components/users/UserList'
import { UserPanel, USER_DETAIL_LABEL, type ResendState } from '@/components/users/UserPanel'
import { UserNotFound, UsersEmpty, UsersLoadError, UsersNoResults, UsersSkeleton } from '@/components/users/UsersPageStates'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import {
  BIOMETRICS_MANAGE_PERMISSION,
  FACE_PAGE_PARAM,
  FACE_PERSON_PARAM,
  FACE_VIEW_VALUE,
  readUsersView,
  USERS_VIEW_PARAM,
  type UsersViewMode,
} from '@/helpers/biometricAdmin'
import {
  DEFAULT_USER_FILTERS,
  hasActiveUserFilters,
  readUserFilters,
  readUserSearch,
  toUserListParams,
  USER_PARAMS,
  USER_SEARCH_MAX_LENGTH,
  userFilterChanges,
  type UserFilters,
} from '@/helpers/userFilters'
import { familyLinkFor } from '@/helpers/userRow'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useMissingParam } from '@/hooks/useMissingParam'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useUserAccountActions } from '@/hooks/useUserAccountActions'
import { useUserDetail, useUserList } from '@/hooks/useUserList'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import { useUserPermissions } from '@/hooks/useUserPermissions'
import type { UserListItem } from '@/types/userAdmin'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LABEL = 'Buscar por nombre, correo o RUT'
const MISSING_MESSAGE = 'No encontramos esa cuenta.'

interface OpenedFromList {
  userOpened?: boolean
}

/** Devuelve el foco a la fila de la cuenta que se cerró (la fila ya está pintada cuando corre el temporizador). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/**
 * Usuarios de Configuración. Con el permiso `biometrics.manage` suma un control "Cuentas | Registro de rostro"
 * (`?view=face`); sin él la vista es solo la de cuentas.
 */
export function UsersView() {
  const { params, update } = useUpdateSearchParams()
  const { hasPermission } = usePermissions()
  const canManageFace = hasPermission(BIOMETRICS_MANAGE_PERMISSION)
  const mode = readUsersView(params, canManageFace)

  const changeMode = (next: UsersViewMode) =>
    update(
      next === 'face'
        ? { [USERS_VIEW_PARAM]: FACE_VIEW_VALUE, [USER_PARAMS.user]: null, [USER_PARAMS.edit]: null, [USER_PARAMS.create]: null }
        : { [USERS_VIEW_PARAM]: null, [FACE_PAGE_PARAM]: null, [FACE_PERSON_PARAM]: null },
    )

  const switcher = canManageFace ? (
    <SegmentedControl
      aria-label="Vista de usuarios"
      options={VIEW_OPTIONS}
      value={mode}
      onChange={changeMode}
      className="max-lg:w-full max-lg:[&>button]:flex-1 lg:[&>button]:min-h-11"
    />
  ) : null

  if (mode === 'face') {
    return (
      <div>
        <ModuleHeader title="Usuarios" actions={switcher} fullWidthActions />
        <BiometricUsersList />
      </div>
    )
  }
  return <UsersAccountsView viewSwitch={switcher} />
}

const VIEW_OPTIONS: ReadonlyArray<SegmentedControlOption<UsersViewMode>> = [
  { value: 'accounts', label: 'Cuentas' },
  { value: 'face', label: 'Registro de rostro' },
]

interface UsersAccountsViewProps {
  /** Control para pasar a "Registro de rostro"; `null` sin el permiso. */
  viewSwitch: ReactNode
}

/**
 * Las cuentas: una lista que dice quién es cada persona, qué puede hacer, dónde vive y en qué
 * estado está su cuenta, con un panel de detalle al lado (en celular, una página completa). Búsqueda, filtros,
 * totales y paginación son del servidor. Todo el estado vive en la URL: `?user=`, `?status=`, `?role=`, `?q=`,
 * `?new=1` y `?edit=`.
 */
function UsersAccountsView({ viewSwitch }: UsersAccountsViewProps) {
  const { params, update: updateParams, open: openParams, dismiss: dismissParams, pushed } = useUpdateSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)
  const { hasPermission } = usePermissions()
  const permissions = useUserPermissions()
  const { canCreate, canUpdate, viewerId } = permissions
  const actionsApi = useUserAccountActions()

  // --- Filtros y búsqueda ---
  const filters = useMemo(() => readUserFilters(params), [params])
  const urlSearch = readUserSearch(params)
  const [search, setSearch] = useState(urlSearch)
  const [searchOpen, setSearchOpen] = useState(false)
  const debouncedSearch = useDebouncedValue(search.trim().slice(0, USER_SEARCH_MAX_LENGTH), SEARCH_DEBOUNCE_MS)
  const syncedSearchRef = useRef(urlSearch)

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
      updateParams({ [USER_PARAMS.search]: debouncedSearch || null })
    }
  }, [debouncedSearch, updateParams])

  const listParams = useMemo(() => toUserListParams(filters, urlSearch), [filters, urlSearch])
  const hasFilters = hasActiveUserFilters(filters, urlSearch)
  const list = useUserList(listParams)

  const userId = params.get(USER_PARAMS.user)
  const editId = params.get(USER_PARAMS.edit)
  const wantsCreate = params.get(USER_PARAMS.create) === '1'
  const openedFromList = (location.state as OpenedFromList | null)?.userOpened === true

  const hrefFor = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params)
      next.set(USER_PARAMS.user, id)
      next.delete(USER_PARAMS.edit)
      return `?${next.toString()}`
    },
    [params],
  )

  const changeFilters = (next: UserFilters) => updateParams({ ...userFilterChanges(next), [USER_PARAMS.user]: null })
  const clearFilters = () => {
    setSearch('')
    syncedSearchRef.current = ''
    updateParams({ ...userFilterChanges(DEFAULT_USER_FILTERS), [USER_PARAMS.search]: null })
  }

  // --- Detalle ---
  const listItem = list.users.find((user) => user.id === userId)
  const detail = useUserDetail(userId, listItem, list.isLoading)
  const selected: UserListItem | undefined = detail.user

  // Un `?user=` que no existe, que no es un UUID o que no está a la vista se avisa y se quita de la URL.
  const clearUser = useCallback(() => updateParams({ [USER_PARAMS.user]: null }), [updateParams])
  const missing = useMissingParam(userId, detail.isMissing, clearUser)

  const closeDetail = () => {
    const closing = userId
    // Si el detalle se abrió desde esta lista, cerrar es volver atrás: así "atrás" del navegador y "Volver"
    // del celular hacen lo mismo y no quedan entradas repetidas. Con un enlace directo no hay a dónde volver.
    if (openedFromList) navigate(-1)
    else updateParams({ [USER_PARAMS.user]: null })
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Formulario ---
  const createTarget = useMemo<UserFormTarget | null>(() => (wantsCreate && canCreate ? { mode: 'create' } : null), [wantsCreate, canCreate])
  const editListItem = list.users.find((user) => user.id === editId)
  const editDetail = useUserDetail(editId, editListItem, list.isLoading)
  const editUserId = editDetail.user?.id
  // El formulario necesita un destino estable: un refetch de la lista no debe reiniciarlo mientras se escribe.
  const editTarget = useMemo<UserFormTarget | null>(
    () => (canUpdate && editDetail.user ? { mode: 'edit', user: editDetail.user } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canUpdate, editUserId],
  )
  const formTarget = editTarget ?? createTarget

  // Abrir el formulario apila una entrada del historial: "Atrás" lo cierra en vez de salir de la pantalla.
  const closeForm = () => dismissParams({ [USER_PARAMS.create]: null, [USER_PARAMS.edit]: null })

  // La entrada del formulario pasa a ser la del detalle: cerrarlo vuelve a la lista.
  const detailState = pushed ? ({ userOpened: true } satisfies OpenedFromList) : undefined

  const handleSaved = (savedId: string, mode: UserFormMode) => {
    if (mode === 'create') updateParams({ [USER_PARAMS.create]: null, [USER_PARAMS.user]: savedId }, { state: detailState })
    else dismissParams({ [USER_PARAMS.edit]: null })
  }

  const handleViewExisting = (id: string) =>
    updateParams(
      { [USER_PARAMS.create]: null, [USER_PARAMS.edit]: null, [USER_PARAMS.user]: id, [USER_PARAMS.search]: null },
      { state: detailState },
    )

  // Un `?edit=` a una cuenta que no existe (o que no está a la vista de quien mira): avisa y limpia el parámetro.
  useEffect(() => {
    if (editId && editDetail.isMissing) {
      toast.info(MISSING_MESSAGE)
      updateParams({ [USER_PARAMS.edit]: null })
    }
  }, [editId, editDetail.isMissing, updateParams])

  // --- Acciones sobre la cuenta ---
  const [disableTarget, setDisableTarget] = useState<UserListItem | null>(null)
  const [eraseTarget, setEraseTarget] = useState<UserListItem | null>(null)
  const { disable, enable, resend, erase } = actionsApi

  const openDisable = (user: UserListItem) => {
    disable.reset()
    setDisableTarget(user)
  }
  const openErase = (user: UserListItem) => {
    erase.reset()
    setEraseTarget(user)
  }

  const resendState = (user: UserListItem): ResendState => {
    const forThisUser = resend.variables?.id === user.id
    return {
      pending: resend.isPending && forThisUser,
      sent: resend.isSuccess && forThisUser,
      error: resend.isError && forThisUser ? resend.error.message : null,
    }
  }

  // --- Contenido ---
  const openCreate = () => openParams({ [USER_PARAMS.create]: '1' })

  let content: ReactNode
  if (missing.missing || (userId && detail.isMissing)) {
    content = <UserNotFound onBack={missing.dismiss} />
  } else if (list.isLoading) {
    content = <UsersSkeleton />
  } else if (list.isError) {
    content = <UsersLoadError onRetry={list.refetch} />
  } else if (list.users.length === 0) {
    content = hasFilters ? <UsersNoResults query={urlSearch} onClear={clearFilters} /> : <UsersEmpty canCreate={canCreate} onCreate={openCreate} />
  } else {
    content = (
      <UserList
        users={list.users}
        total={list.total}
        selectedId={userId}
        hrefFor={hrefFor}
        viewerId={viewerId}
        stale={list.isStale}
        hasMore={list.hasMore}
        isFetchingMore={list.isFetchingMore}
        onMore={list.fetchMore}
      />
    )
  }

  let detailContent: ReactNode = null
  if (userId && !detail.isMissing) {
    if (selected) {
      detailContent = (
        <UserPanel
          user={selected}
          actions={permissions.actionsFor(selected)}
          now={now}
          familyHref={hasPermission('families.read') ? familyLinkFor(selected) : null}
          resend={resendState(selected)}
          enabling={enable.isPending && enable.variables?.id === selected.id}
          onClose={closeDetail}
          onEdit={(user) => openParams({ [USER_PARAMS.edit]: user.id })}
          onDisable={openDisable}
          onEnable={(user) => enable.mutate(user)}
          onResend={(user) => resend.mutate(user)}
          onErase={openErase}
        />
      )
    } else if (detail.isLoading) {
      detailContent = <DetailLoading label={USER_DETAIL_LABEL} onClose={closeDetail} />
    } else if (detail.error) {
      detailContent = <DetailFailure label={USER_DETAIL_LABEL} error={detail.error} onRetry={detail.refetch} onClose={closeDetail} />
    }
  }

  const headerActions = (
    <>
      {viewSwitch}
      {isDesktop ? <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="lg:w-80" /> : null}
      {isDesktop ? null : (
        <button
          type="button"
          aria-label="Buscar usuario"
          aria-expanded={searchOpen || search !== ''}
          onClick={() => setSearchOpen((open) => !open)}
          className="flex size-11 items-center justify-center rounded-xl text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          <MagnifyingGlassIcon aria-hidden="true" className="size-5" />
        </button>
      )}
      {canCreate ? (
        <Button color="brand" aria-label="Nuevo usuario" className={BRAND_BUTTON_FIT} onClick={openCreate}>
          <PlusIcon aria-hidden="true" className="size-[18px]" />
          <span aria-hidden="true" className="lg:hidden">
            Nuevo
          </span>
          <span aria-hidden="true" className="max-lg:hidden">
            Nuevo usuario
          </span>
        </Button>
      ) : null}
    </>
  )

  return (
    <div>
      <ModuleHeader title="Usuarios" actions={headerActions} />

      <div className="flex flex-col gap-5 lg:gap-[22px]">
        {!isDesktop && (searchOpen || search !== '') ? <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-full" /> : null}

        <UserFilterBar filters={filters} counts={list.counts} roles={permissions.roles} onChange={changeFilters} />

        <ListDetailLayout list={content} detail={detailContent} placeholder="Elige una persona para ver su detalle." isDesktop={isDesktop} />
      </div>

      <UserFormSheet target={formTarget} onClose={closeForm} onSaved={handleSaved} onViewExisting={handleViewExisting} />
      <UserDisableSheet
        user={disableTarget}
        busy={disable.isPending}
        error={disable.isError ? disable.error.message : null}
        onConfirm={(user) => disable.mutate(user, { onSuccess: () => setDisableTarget(null) })}
        onClose={() => setDisableTarget(null)}
      />
      <UserEraseSheet
        user={eraseTarget}
        busy={erase.isPending}
        error={erase.isError ? erase.error.message : null}
        onConfirm={(user) => erase.mutate(user, { onSuccess: () => setEraseTarget(null) })}
        onClose={() => setEraseTarget(null)}
      />
    </div>
  )
}
