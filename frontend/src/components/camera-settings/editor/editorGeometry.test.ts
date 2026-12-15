import { describe, expect, it } from 'vitest'
import { centroid, clamp01, computeVideoRect, findNearestEdge, pixelDistance, toNormalizedPoint } from './editorGeometry'

describe('editorGeometry', () => {
  it('clamp01 recorta', () => {
    expect([clamp01(-1), clamp01(0.4), clamp01(7)]).toEqual([0, 0.4, 1])
  })

  it('un video más ancho que el contenedor deja franjas arriba y abajo', () => {
    const rect = computeVideoRect(400, 400, 1920, 1080)
    expect(rect).toEqual({ left: 0, top: (400 - 225) / 2, width: 400, height: 225 })
  })

  it('un video más alto que el contenedor deja franjas a los lados', () => {
    const rect = computeVideoRect(800, 300, 1080, 1080)
    expect(rect).toEqual({ left: 250, top: 0, width: 300, height: 300 })
  })

  it('sin medidas no hay rectángulo', () => {
    expect(computeVideoRect(0, 300, 1920, 1080)).toBeNull()
    expect(computeVideoRect(300, 300, 0, 1080)).toBeNull()
  })

  it('toNormalizedPoint mide desde la esquina y recorta al borde', () => {
    const rect = { left: 100, top: 50, width: 200, height: 100 }
    expect(toNormalizedPoint(rect, 200, 100)).toEqual({ x: 0.5, y: 0.5 })
    expect(toNormalizedPoint(rect, 0, 900)).toEqual({ x: 0, y: 1 })
    expect(toNormalizedPoint({ ...rect, width: 0 }, 200, 100)).toBeNull()
  })

  it('pixelDistance usa los píxeles reales, no las unidades normalizadas', () => {
    expect(pixelDistance({ x: 0, y: 0 }, { x: 1, y: 0 }, 640, 360)).toBe(640)
    expect(pixelDistance({ x: 0, y: 0 }, { x: 0, y: 1 }, 640, 360)).toBe(360)
  })

  it('findNearestEdge encuentra el lado tocado y su punto de inserción', () => {
    const square = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.9, y: 0.9 },
      { x: 0.1, y: 0.9 },
    ]
    const hit = findNearestEdge([square], { x: 0.5, y: 0.12 }, 1000, 1000, 30)
    expect(hit).toMatchObject({ zoneIndex: 0, insertIndex: 1 })
    expect(hit?.point.y).toBeCloseTo(0.1)
    expect(findNearestEdge([square], { x: 0.5, y: 0.5 }, 1000, 1000, 30)).toBeNull()
  })

  it('findNearestEdge también considera el lado que cierra el polígono', () => {
    const triangle = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.9, y: 0.9 },
    ]
    expect(findNearestEdge([triangle], { x: 0.5, y: 0.5 }, 1000, 1000, 20)).toMatchObject({ insertIndex: 3 })
  })

  it('centroid promedia los vértices', () => {
    expect(centroid([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])).toEqual({ x: 0.5, y: 0.5 })
    expect(centroid([])).toEqual({ x: 0.5, y: 0.5 })
  })
})
