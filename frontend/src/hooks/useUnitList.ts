import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { getUnitById, listUnits } from '@/api/UnitAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { isMissingStatus, isUuid } from '@/helpers/householdIds'
import { UNIT_PAGE_SIZE } from '@/helpers/unitFilters'
import { unitDetailKey, unitListKey } from '@/hooks/householdKeys'
import type { ListUnitsParams, UnitCounts, UnitDetail, UnitListItem } from '@/types/index'

interface UnitListResult {
  units: UnitListItem[]
  total: number
  /** Totales del alcance: no dependen de la búsqueda. `undefined` mientras llegan. */
  counts: UnitCounts | undefined
  isLoading: boolean
  isError: boolean
  hasMore: boolean
  isFetchingMore: boolean
  fetchMore: () => void
  refetch: () => void
}

/** Lista paginada en el servidor ("Ver más" pide la página siguiente). */
export function useUnitList(params: ListUnitsParams, enabled = true): UnitListResult {
  const query = useInfiniteQuery({
    queryKey: unitListKey(params),
    initialPageParam: 1,
    enabled,
    queryFn: ({ pageParam }) => listUnits({ ...params, page: pageParam, limit: UNIT_PAGE_SIZE }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return lastPage.items.length > 0 && loaded < lastPage.total ? lastPage.page + 1 : undefined
    },
    // Al escribir o cambiar de filtro se sigue viendo la lista anterior hasta que llega la nueva.
    placeholderData: keepPreviousData,
  })

  const units = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  const lastPage = query.data?.pages.at(-1)

  return {
    units,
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

interface UnitDetailResult {
  /** El detalle cuando llegó; mientras tanto, la fila de la lista. */
  unit: UnitListItem | UnitDetail | undefined
  /** Solo con el detalle: el historial no viaja en la lista. */
  detail: UnitDetail | undefined
  isLoading: boolean
  /** El id no es un UUID, o el servidor responde 400, 403 o 404: la unidad no existe o no está a la vista. */
  isMissing: boolean
  error: unknown
  refetch: () => void
}

/** Detalle de la unidad abierta, con la fila de la lista como apoyo mientras carga. */
export function useUnitDetail(id: string | null, listItem: UnitListItem | undefined): UnitDetailResult {
  const query = useQuery({
    queryKey: unitDetailKey(id ?? ''),
    queryFn: () => getUnitById(id ?? ''),
    enabled: isUuid(id),
    retry: (count, error) => !isMissingStatus(getApiErrorStatus(error)) && count < 1,
  })
  const detail = query.data
  const isMissing = id !== null && (!isUuid(id) || (query.isError && isMissingStatus(getApiErrorStatus(query.error))))

  return {
    unit: detail ?? listItem,
    detail,
    isLoading: query.isLoading && !listItem,
    isMissing,
    error: listItem && !isMissing ? null : query.error,
    refetch: () => void query.refetch(),
  }
}
