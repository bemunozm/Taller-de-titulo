import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { listVehicles } from '@/api/VehicleAPI'
import type { ListVehiclesParams, VehicleView } from '@/types/index'

/** Cuántos vehículos trae cada página ("Ver más" pide la siguiente). */
export const VEHICLE_PAGE_SIZE = 20

/** Prefijo común: `invalidateQueries({ queryKey: VEHICLES_KEY })` refresca lista, totales y detalles. */
export const VEHICLES_KEY = ['vehicles'] as const

export const vehicleListKey = (params: ListVehiclesParams) => [...VEHICLES_KEY, 'list', params] as const
export const vehicleStatsKey = [...VEHICLES_KEY, 'stats'] as const
export const vehicleDetailKey = (id: string) => [...VEHICLES_KEY, 'detail', id] as const
export const vehiclePassagesKey = (id: string) => [...VEHICLES_KEY, 'passages', id] as const
export const vehicleByPlateKey = (plate: string) => [...VEHICLES_KEY, 'by-plate', plate] as const
/** La vista resuelve `?plate=` con su propia clave (sin caché): no comparte datos con `vehicleByPlateKey`. */
export const vehicleResolvePlateKey = (plate: string) => [...VEHICLES_KEY, 'resolve-plate', plate] as const

interface VehicleListResult {
  vehicles: VehicleView[]
  total: number
  isLoading: boolean
  isError: boolean
  hasMore: boolean
  isFetchingMore: boolean
  fetchMore: () => void
  refetch: () => void
}

/** Lista paginada en el servidor (`limit`/`offset`) con búsqueda, grupo, estado y orden. */
export function useVehicleList(params: ListVehiclesParams): VehicleListResult {
  const query = useInfiniteQuery({
    queryKey: vehicleListKey(params),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listVehicles({ ...params, limit: VEHICLE_PAGE_SIZE, offset: pageParam }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return lastPage.items.length > 0 && loaded < lastPage.total ? loaded : undefined
    },
    // Al escribir o cambiar de pestaña se sigue viendo la lista anterior hasta que llega la nueva.
    placeholderData: keepPreviousData,
  })

  const vehicles = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])
  const total = query.data?.pages.at(-1)?.total ?? 0

  return {
    vehicles,
    total,
    isLoading: query.isLoading,
    isError: query.isError,
    hasMore: query.hasNextPage,
    isFetchingMore: query.isFetchingNextPage,
    fetchMore: () => void query.fetchNextPage(),
    refetch: () => void query.refetch(),
  }
}
