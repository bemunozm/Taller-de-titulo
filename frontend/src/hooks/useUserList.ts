import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { getUserById, getUsers } from '@/api/UserAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { isMissingStatus, isUuid } from '@/helpers/householdIds'
import { USER_PAGE_SIZE } from '@/helpers/userFilters'
import type { ListUsersParams, UserCounts, UserListItem } from '@/types/userAdmin'

/** Prefijo común: `invalidateQueries({ queryKey: USERS_KEY })` refresca lista, detalles y opciones. */
export const USERS_KEY = ['users'] as const

export const userListKey = (params: ListUsersParams) => [...USERS_KEY, 'list', params] as const
export const userDetailKey = (id: string) => [...USERS_KEY, 'detail', id] as const

interface UserListResult {
  users: UserListItem[]
  total: number
  /** Totales del condominio por estado; no dependen de la búsqueda ni de los filtros. */
  counts: UserCounts | undefined
  isLoading: boolean
  isError: boolean
  /** Se muestra la lista anterior mientras llega la del filtro o la búsqueda nuevos. */
  isStale: boolean
  hasMore: boolean
  isFetchingMore: boolean
  fetchMore: () => void
  refetch: () => void
}

/** Lista paginada en el servidor (`page`/`limit`) con búsqueda, estado y rol; "Ver más" pide la siguiente página. */
export function useUserList(params: ListUsersParams): UserListResult {
  const query = useInfiniteQuery({
    queryKey: userListKey(params),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => getUsers({ ...params, page: pageParam, limit: USER_PAGE_SIZE }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return lastPage.items.length > 0 && loaded < lastPage.total ? pages.length + 1 : undefined
    },
    // Al escribir o cambiar de filtro se sigue viendo la lista anterior hasta que llega la nueva.
    placeholderData: keepPreviousData,
  })

  const users = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  const lastPage = query.data?.pages.at(-1)

  return {
    users,
    total: lastPage?.total ?? 0,
    counts: lastPage?.counts,
    isLoading: query.isLoading,
    isError: query.isError,
    isStale: query.isPlaceholderData,
    hasMore: query.hasNextPage,
    isFetchingMore: query.isFetchingNextPage,
    fetchMore: () => void query.fetchNextPage(),
    refetch: () => void query.refetch(),
  }
}

interface UserDetailResult {
  user: UserListItem | undefined
  isLoading: boolean
  /** El id no es un UUID, o el servidor responde 400, 403 o 404: la cuenta no existe o no está a la vista. */
  isMissing: boolean
  error: unknown
  refetch: () => void
}

/**
 * Cuenta por id: la de la lista si ya está cargada; si no (un enlace directo, o una cuenta que un filtro
 * sacó de la lista), `GET /users/:id`; `waitForList` aplaza esa petición mientras la lista llega por primera vez.
 */
export function useUserDetail(id: string | null, listItem: UserListItem | undefined, waitForList = false): UserDetailResult {
  const query = useQuery({
    queryKey: userDetailKey(id ?? ''),
    queryFn: () => getUserById(id as string),
    // Mientras la lista llega no se pide el detalle: lo más probable es que la cuenta venga en ella.
    enabled: isUuid(id) && !listItem && !waitForList,
    retry: false,
  })
  const status = getApiErrorStatus(query.error)
  return {
    user: listItem ?? query.data,
    isLoading: id !== null && !listItem && isUuid(id) && (waitForList || query.isLoading),
    isMissing: id !== null && !listItem && !waitForList && (!isUuid(id) || isMissingStatus(status)),
    error: query.error,
    refetch: () => void query.refetch(),
  }
}
