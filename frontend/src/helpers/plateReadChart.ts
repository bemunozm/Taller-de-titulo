import { HOURS, WEEKDAYS } from './metricsCharts'
import { share } from './metricsFormat'
import type { PlateReadRateMetrics } from '@/types/metrics'

/** Cálculos puros de la sección "Lectura de patentes" (mapa de horas y franja diurna). */

export interface ReadGrid {
  /** `crossings[weekday - 1][hour]` y `read[weekday - 1][hour]`. */
  crossings: number[][]
  read: number[][]
  hourCrossings: number[]
  hourRead: number[]
  total: number
}

export function buildReadGrid(cells: PlateReadRateMetrics['hourly']): ReadGrid {
  const crossings = WEEKDAYS.map(() => HOURS.map(() => 0))
  const read = WEEKDAYS.map(() => HOURS.map(() => 0))
  for (const cell of cells) {
    crossings[cell.weekday - 1][cell.hour] += cell.crossings
    read[cell.weekday - 1][cell.hour] += cell.read
  }
  const hourCrossings = HOURS.map((hour) => crossings.reduce((sum, row) => sum + row[hour], 0))
  const hourRead = HOURS.map((hour) => read.reduce((sum, row) => sum + row[hour], 0))
  return { crossings, read, hourCrossings, hourRead, total: hourCrossings.reduce((sum, value) => sum + value, 0) }
}

/** Porcentaje de lectura de una celda; `null` si no hubo vehículos (no es 0 %: no hay nada que medir). */
export function readRateOf(read: number, crossings: number): number | null {
  return crossings > 0 ? share(read, crossings) : null
}

/** Porcentaje de color (10 a 100): más color = más patentes leídas; la celda sin vehículos queda tenue. */
export function readLevel(rate: number | null): number {
  if (rate === null) return 10
  return Math.round(10 + Math.max(0, Math.min(100, rate)) * 0.9)
}

/** Columnas de la rejilla (1 = primera hora) que cubre la franja diurna: de `start` incluida a `end` excluida. */
export function bandColumns(band: Pick<PlateReadRateMetrics['band'], 'startMinutes' | 'endMinutes'>): { from: number; to: number } {
  const from = Math.floor(band.startMinutes / 60)
  const to = Math.ceil(band.endMinutes / 60)
  return { from: Math.max(0, from), to: Math.min(24, to) }
}

/** `07:00 a 20:00`. */
export function describeBand(band: Pick<PlateReadRateMetrics['band'], 'start' | 'end'>): string {
  return `${band.start} a ${band.end}`
}
