/** Cuánto se desvanece una fila eliminada antes de salir de la lista (solo opacidad: nada cambia de alto). */
export const ROW_EXIT_MS = 150

/** Espera antes de refrescar la lista tras eliminar: 0 con "reducir movimiento", porque entonces no hay animación. */
export function getRowExitDelay(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return ROW_EXIT_MS
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ROW_EXIT_MS
}
