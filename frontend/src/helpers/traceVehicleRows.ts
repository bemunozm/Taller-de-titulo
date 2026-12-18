import type { AccessAttempt } from '@/api/DetectionsAPI'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'

/**
 * Filas de la pestaña Vehículos: los intentos con patente y los vehículos que cruzaron sin que se
 * leyera la patente, mezclados por hora. Son dos listas paginadas por separado, así que la mezcla
 * solo muestra lo que ya cubren las dos: si una lista tiene más páginas, lo más viejo que lo ya cargado
 * de ella queda oculto hasta que "Ver más" la complete (así una fila nunca aparece "en el medio" después).
 */

export type VehicleFeedRow =
  | { kind: 'attempt'; id: string; time: string; attempt: AccessAttempt }
  | { kind: 'crossing'; id: string; time: string; crossing: VehicleCrossingItem }

/** Los cruces comparten URL con los intentos: su id lleva este prefijo para no chocar con el de un intento. */
export const CROSSING_ROW_PREFIX = 'crossing-'

export function crossingRowId(crossing: VehicleCrossingItem): string {
  return `${CROSSING_ROW_PREFIX}${crossing.id}`
}

/** Id del cruce detrás de un `?item=`; `null` si el valor es de un intento. */
export function crossingIdFromRowId(rowId: string): string | null {
  return rowId.startsWith(CROSSING_ROW_PREFIX) ? rowId.slice(CROSSING_ROW_PREFIX.length) : null
}

export function vehicleRowId(row: VehicleFeedRow): string {
  return row.id
}

export function vehicleRowTime(row: VehicleFeedRow): string {
  return row.time
}

function timeOf(value: string): number {
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? 0 : time
}

export interface MergeSide {
  /** Filas ya cargadas de esa lista, de la más nueva a la más antigua. */
  rows: ReadonlyArray<VehicleFeedRow>
  /** ¿Quedan páginas por pedir? */
  hasMore: boolean
}

/** Momento más antiguo cargado de un lado con más páginas; `-Infinity` si ya lo tiene todo. */
function floorOf(side: MergeSide): number {
  if (!side.hasMore || side.rows.length === 0) return Number.NEGATIVE_INFINITY
  return timeOf(side.rows[side.rows.length - 1].time)
}

/** Mezcla las dos listas por hora (más nuevo primero) sin mostrar nada más viejo que lo cargado de una lista incompleta. */
export function mergeVehicleRows(attempts: MergeSide, crossings: MergeSide): VehicleFeedRow[] {
  const floor = Math.max(floorOf(attempts), floorOf(crossings))
  return [...attempts.rows, ...crossings.rows]
    .filter((row) => timeOf(row.time) >= floor)
    .sort((a, b) => timeOf(b.time) - timeOf(a.time) || (a.id < b.id ? -1 : 1))
}

/** Qué lista pedir con "Ver más": la que tiene más páginas y llegó menos atrás en el tiempo. */
export function sideToExtend(attempts: MergeSide, crossings: MergeSide): 'attempts' | 'crossings' | null {
  if (attempts.hasMore && crossings.hasMore) {
    return timeOf(attempts.rows[attempts.rows.length - 1]?.time ?? '') >= timeOf(crossings.rows[crossings.rows.length - 1]?.time ?? '')
      ? 'attempts'
      : 'crossings'
  }
  if (attempts.hasMore) return 'attempts'
  if (crossings.hasMore) return 'crossings'
  return null
}
