/**
 * Distribución compartida de las barras de filtros de PC (Auditoría y Registros técnicos):
 * una pila de filas con el mismo espacio entre ellas, y una rejilla de selects de columnas
 * iguales, con el mismo ancho tope en las dos vistas para que se vean de la misma familia.
 */

export const FILTER_STACK = 'flex flex-col gap-3'

/**
 * Fila de selects y acciones: los selects a la izquierda y las acciones a la derecha; si no
 * caben, cada grupo entero baja de línea y queda a la izquierda.
 */
export const FILTER_ROW = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-3'

/** Fila de período y tipo: uno a cada lado; si no caben, el segundo baja entero. */
export const FILTER_PRIMARY_ROW = 'flex flex-wrap items-center justify-between gap-x-6 gap-y-3'

const FILTER_GRIDS = {
  2: 'grid min-w-0 grid-cols-[repeat(2,minmax(0,13rem))] gap-3',
  3: 'grid min-w-0 grid-cols-[repeat(3,minmax(0,13rem))] gap-3',
  4: 'grid min-w-0 grid-cols-[repeat(4,minmax(0,13rem))] gap-3',
} as const

export function filterGridClass(columns: keyof typeof FILTER_GRIDS): string {
  return FILTER_GRIDS[columns]
}
