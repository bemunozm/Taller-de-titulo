import type { HourlyMetrics } from '@/types/metrics'

/** Cálculos puros de los gráficos de Métricas (escalas y mapa de horas). */

export interface Axis {
  max: number
  ticks: number[]
}

/** Eje con números redondos (1, 2, 5 × 10^n) y como máximo 4 tramos: 151 → 0, 50, 100, 150, 200. */
export function niceAxis(maxValue: number): Axis {
  if (!(maxValue > 0)) return { max: 4, ticks: [0, 1, 2, 3, 4] }
  let step = 1
  for (let magnitude = 1; ; magnitude *= 10) {
    const found = [1, 2, 5].map((m) => m * magnitude).find((candidate) => maxValue / candidate <= 4)
    if (found !== undefined) {
      step = found
      break
    }
  }
  const intervals = Math.max(1, Math.ceil(maxValue / step))
  const ticks = Array.from({ length: intervals + 1 }, (_, i) => i * step)
  return { max: intervals * step, ticks }
}

/** Posiciones (índices) de las etiquetas del eje X: todas si son pocas, y si no, repartidas sin pegarse a los bordes. */
export function xLabelIndexes(count: number): number[] {
  if (count <= 0) return []
  if (count <= 7) return Array.from({ length: count }, (_, i) => i)
  const step = Math.ceil(count / 5)
  const indexes: number[] = []
  for (let i = 0; i < count; i += step) {
    const center = (i + 0.5) / count
    if (center >= 0.06 && center <= 0.94) indexes.push(i)
  }
  return indexes
}

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour)

export interface HourlyGrid {
  /** `cells[weekday - 1][hour]`: pasadas en esa hora de ese día de la semana. */
  cells: number[][]
  /** Pasadas por hora sumando todos los días de la semana. */
  hourTotals: number[]
  max: number
  totalMax: number
  total: number
}

export function buildHourlyGrid(data: HourlyMetrics['data']): HourlyGrid {
  const cells = WEEKDAYS.map(() => HOURS.map(() => 0))
  for (const cell of data) cells[cell.weekday - 1][cell.hour] += cell.count
  const hourTotals = HOURS.map((hour) => cells.reduce((sum, row) => sum + row[hour], 0))
  return {
    cells,
    hourTotals,
    max: Math.max(0, ...cells.flat()),
    totalMax: Math.max(0, ...hourTotals),
    total: hourTotals.reduce((sum, value) => sum + value, 0),
  }
}

/** Porcentaje de color (10 a 100) de una celda: la celda vacía queda tenue, pero visible. */
export function heatLevel(count: number, max: number): number {
  if (max <= 0 || count <= 0) return 10
  return Math.round(10 + (count / max) * 90)
}
