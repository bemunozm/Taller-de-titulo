import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { getFamilyById, listFamilies } from '@/api/FamilyAPI'
import { FAMILY_PAGE_SIZE } from '@/helpers/familyFilters'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { isMissingStatus, isUuid } from '@/helpers/householdIds'
import { familyDetailKey, familyListKey } from '@/hooks/householdKeys'
import type { FamilyCounts, FamilyDetail, FamilyListItem, ListFamiliesParams } from '@/types/index'

interface FamilyListResult {
  families: FamilyListItem[]
  total: number
  /** Totales del alcance: no dependen de la búsqueda. `undefined` mientras llegan. */
  counts: FamilyCounts | undefined
  isLoading: boolean
  isError: boolean
  hasMore: boolean
  isFetchingMore: boolean
  fetchMore: () => void
  refetch: () => void
}

/** Lista paginada en el servidor ("Ver más" pide la página siguiente). */
export function useFamilyList(params: ListFamiliesParams): FamilyListResult {
  const query = useInfiniteQuery({
    queryKey: familyListKey(params),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => listFamilies({ ...params, page: pageParam, limit: FAMILY_PAGE_SIZE }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return lastPage.items.length > 0 && loaded < lastPage.total ? lastPage.page + 1 : undefined
    },
    placeholderData: keepPreviousData,
  })

  const families = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  const lastPage = query.data?.pages.at(-1)

  return {
    families,
    total: lastPage?.total ?? 0,
    counts: lastPage?.counts,
    isLoading: query.isLoading,
    isError: query.isError,
    hasMore: query.hasNextPage,
    isFetchingMore: query.isFetchingNextPage,
    fetchMore: () => void query.fetchNextPage(),
    refetch: () => void query.refetch(),
  }
}

interface FamilyDetailResult {
  /** El detalle cuando llegó; mientras tanto, la fila de la lista. */
  family: FamilyListItem | FamilyDetail | undefined
  /** Solo con el detalle: los miembros completos y las unidades anteriores no viajan en la lista. */
  detail: FamilyDetail | undefined
  isLoading: boolean
  /** El id no es un UUID, o el servidor responde 400, 403 o 404: la familia no existe o no está a la vista. */
  isMissing: boolean
  error: unknown
  refetch: () => void
}

/** Detalle de la familia abierta, con la fila de la lista como apoyo mientras carga. */
export function useFamilyDetail(id: string | null, listItem: FamilyListItem | undefined): FamilyDetailResult {
  const query = useQuery({
    queryKey: familyDetailKey(id ?? ''),
    queryFn: () => getFamilyById(id ?? ''),
    enabled: isUuid(id),
    retry: (count, error) => !isMissingStatus(getApiErrorStatus(error)) && count < 1,
  })
  const detail = query.data
  const isMissing = id !== null && (!isUuid(id) || (query.isError && isMissingStatus(getApiErrorStatus(query.error))))

  return {
    family: detail ?? listItem,
    detail,
    isLoading: query.isLoading && !listItem,
    isMissing,
    error: listItem && !isMissing ? null : query.error,
    refetch: () => void query.refetch(),
  }
}
