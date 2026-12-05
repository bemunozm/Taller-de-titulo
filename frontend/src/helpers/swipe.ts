export type SwipeDirection = 'previous' | 'next'

export interface SwipeMeasure {
  /** Desplazamiento horizontal en px (negativo = hacia la izquierda). */
  dx: number
  /** Desplazamiento vertical en px. */
  dy: number
  elapsedMs: number
}

/** Distancia que basta por sí sola. */
export const SWIPE_MIN_DISTANCE_PX = 56
/** Distancia mínima de un gesto corto, que debe además ser rápido. */
export const SWIPE_MIN_FLICK_DISTANCE_PX = 24
export const SWIPE_MIN_FLICK_VELOCITY_PX_PER_MS = 0.45
/** El gesto debe ser claramente horizontal: así no choca con el scroll vertical. */
const HORIZONTAL_DOMINANCE = 1.5

/**
 * Interpreta un gesto táctil como "cámara anterior/siguiente". Deslizar hacia
 * la izquierda avanza (como pasar una página); hacia la derecha retrocede.
 */
export function resolveSwipe({ dx, dy, elapsedMs }: SwipeMeasure): SwipeDirection | null {
  const distance = Math.abs(dx)
  if (distance <= Math.abs(dy) * HORIZONTAL_DOMINANCE) return null

  const velocity = elapsedMs > 0 ? distance / elapsedMs : Number.POSITIVE_INFINITY
  const isLongEnough = distance >= SWIPE_MIN_DISTANCE_PX
  const isFlick = distance >= SWIPE_MIN_FLICK_DISTANCE_PX && velocity >= SWIPE_MIN_FLICK_VELOCITY_PX_PER_MS
  if (!isLongEnough && !isFlick) return null

  return dx < 0 ? 'next' : 'previous'
}
