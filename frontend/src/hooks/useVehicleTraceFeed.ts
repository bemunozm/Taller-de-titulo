import { useMemo } from 'react'
import type { AccessAttempt } from '@/api/DetectionsAPI'
import { crossingRowId, mergeVehicleRows, sideToExtend, type VehicleFeedRow } from '@/helpers/traceVehicleRows'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'
import type { TraceFeed } from './useTraceFeed'

interface UseVehicleTraceFeedOptions {
  attempts: TraceFeed<AccessAttempt>
  crossings: TraceFeed<VehicleCrossingItem>
  attemptsEnabled: boolean
  crossingsEnabled: boolean
}

const EMPTY_ATTEMPT_ROWS: VehicleFeedRow[] = []

/**
 * Junta la lista de intentos y la de vehículos sin patente en una sola con la misma forma que
 * `TraceFeed`. Una lista apagada (otro filtro, o sin permiso) no cuenta; si falla la de cruces
 * y la de intentos va bien, la página sigue y solo avisa que no pudo actualizar.
 */
export function useVehicleTraceFeed({ attempts, crossings, attemptsEnabled, crossingsEnabled }: UseVehicleTraceFeedOptions): TraceFeed<VehicleFeedRow> {
  const attemptRows = useMemo<VehicleFeedRow[]>(
    () => (attemptsEnabled ? attempts.rows.map((attempt) => ({ kind: 'attempt', id: attempt.id, time: attempt.createdAt, attempt })) : EMPTY_ATTEMPT_ROWS),
    [attempts.rows, attemptsEnabled],
  )
  const crossingRows = useMemo<VehicleFeedRow[]>(
    () =>
      crossingsEnabled
        ? crossings.rows.map((crossing) => ({ kind: 'crossing', id: crossingRowId(crossing), time: crossing.crossedAt, crossing }))
        : EMPTY_ATTEMPT_ROWS,
    [crossings.rows, crossingsEnabled],
  )

  const attemptSide = { rows: attemptRows, hasMore: attemptsEnabled && attempts.hasMore }
  const crossingSide = { rows: crossingRows, hasMore: crossingsEnabled && crossings.hasMore }
  const rows = useMemo(
    () => mergeVehicleRows(attemptSide, crossingSide),
    // Las dos listas ya vienen memorizadas: se recalcula solo cuando cambian sus filas o si tienen más páginas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attemptRows, crossingRows, attemptSide.hasMore, crossingSide.hasMore],
  )

  const primaryFailed = attemptsEnabled ? attempts.isError : crossings.isError

  return {
    rows,
    total: (attemptsEnabled ? attempts.total : 0) + (crossingsEnabled ? crossings.total : 0),
    pendingCount: (attemptsEnabled ? attempts.pendingCount : 0) + (crossingsEnabled ? crossings.pendingCount : 0),
    revealPending: () => {
      if (attemptsEnabled) attempts.revealPending()
      if (crossingsEnabled) crossings.revealPending()
    },
    isLoading: (attemptsEnabled && attempts.isLoading) || (crossingsEnabled && crossings.isLoading),
    // Si falla la lista principal no hay nada que mostrar; si solo falla la de cruces, la de intentos sigue.
    isError: primaryFailed,
    error: (attemptsEnabled ? attempts.error : crossings.error) ?? null,
    isStale: (attemptsEnabled && attempts.isStale) || (crossingsEnabled && (crossings.isStale || (crossings.isError && attemptsEnabled))),
    isFetching: (attemptsEnabled && attempts.isFetching) || (crossingsEnabled && crossings.isFetching),
    isFetchingMore: (attemptsEnabled && attempts.isFetchingMore) || (crossingsEnabled && crossings.isFetchingMore),
    hasMore: attemptSide.hasMore || crossingSide.hasMore,
    fetchMore: () => {
      const next = sideToExtend(attemptSide, crossingSide)
      if (next === 'attempts') attempts.fetchMore()
      else if (next === 'crossings') crossings.fetchMore()
    },
    refetch: () => {
      if (attemptsEnabled) attempts.refetch()
      if (crossingsEnabled) crossings.refetch()
    },
    dataUpdatedAt: Math.max(attemptsEnabled ? attempts.dataUpdatedAt : 0, crossingsEnabled ? crossings.dataUpdatedAt : 0),
  }
}
