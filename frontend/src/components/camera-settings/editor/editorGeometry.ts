import type { ZonePoint } from '@/types/index'

export interface SurfaceRect {
  left: number
  top: number
  width: number
  height: number
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

/**
 * Rectángulo que ocupa el video dentro de su contenedor con `object-fit: contain` (franjas negras a los
 * lados o arriba y abajo). Es la superficie sobre la que se dibuja: las coordenadas 0 a 1 son suyas.
 */
export function computeVideoRect(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
): SurfaceRect | null {
  if (!(containerWidth > 0 && containerHeight > 0 && videoWidth > 0 && videoHeight > 0)) return null
  const videoRatio = videoWidth / videoHeight
  const containerRatio = containerWidth / containerHeight
  if (containerRatio > videoRatio) {
    const width = containerHeight * videoRatio
    return { left: (containerWidth - width) / 2, top: 0, width, height: containerHeight }
  }
  const height = containerWidth / videoRatio
  return { left: 0, top: (containerHeight - height) / 2, width: containerWidth, height }
}

/** De una posición de pantalla a coordenadas 0 a 1 de la superficie (recortadas al borde). */
export function toNormalizedPoint(
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
): ZonePoint | null {
  if (!(rect.width > 0 && rect.height > 0)) return null
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  }
}

/** Distancia en píxeles entre dos puntos normalizados de una superficie de `width` x `height`. */
export function pixelDistance(a: ZonePoint, b: ZonePoint, width: number, height: number): number {
  return Math.hypot((a.x - b.x) * width, (a.y - b.y) * height)
}

export interface EdgeHit {
  zoneIndex: number
  /** Posición donde entra el punto nuevo (después del vértice `insertIndex - 1`). */
  insertIndex: number
  point: ZonePoint
  distance: number
}

/**
 * Lado de polígono más cercano a `point` dentro de `thresholdPx` (en píxeles de pantalla, no en
 * unidades normalizadas, porque la superficie no es cuadrada). Sirve para insertar un punto tocando el borde.
 */
export function findNearestEdge(
  zones: ReadonlyArray<ReadonlyArray<ZonePoint>>,
  point: ZonePoint,
  width: number,
  height: number,
  thresholdPx: number,
): EdgeHit | null {
  let best: EdgeHit | null = null
  for (const [zoneIndex, points] of zones.entries()) {
    for (const [index, from] of points.entries()) {
      const to = points[(index + 1) % points.length]
      if (!to) continue
      const ax = from.x * width
      const ay = from.y * height
      const dx = to.x * width - ax
      const dy = to.y * height - ay
      const lengthSquared = dx * dx + dy * dy
      if (lengthSquared === 0) continue
      const px = point.x * width
      const py = point.y * height
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
      const distance = Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
      if (distance <= thresholdPx && (best === null || distance < best.distance)) {
        best = {
          zoneIndex,
          insertIndex: index + 1,
          point: { x: (ax + t * dx) / width, y: (ay + t * dy) / height },
          distance,
        }
      }
    }
  }
  return best
}

/** Centro de un polígono (promedio de sus vértices): donde va su rótulo. */
export function centroid(points: ReadonlyArray<ZonePoint>): ZonePoint {
  if (points.length === 0) return { x: 0.5, y: 0.5 }
  const total = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), { x: 0, y: 0 })
  return { x: total.x / points.length, y: total.y / points.length }
}
