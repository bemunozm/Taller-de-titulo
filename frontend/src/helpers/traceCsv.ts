import type { AccessAttempt } from '@/api/DetectionsAPI'
import { getAttemptDirection, getDirectionLabel } from './accessDecision'
import { getAttemptStatusMeta } from './gateSafety'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'
import { hasPlateImage } from './mediaPaths'
import { formatPercent } from './technicalData'
import { getVehicleSummary } from './vehicleSummary'

/** CSV de los pasos de vehículos filtrados: se abre bien en Excel (BOM UTF-8, coma y comillas escapadas). */

const BOM = '﻿'

export const VEHICLE_CSV_HEADERS = [
  'Fecha',
  'Resultado',
  'Patente',
  'Quién',
  'Cámara',
  'Dirección',
  'Motivo',
  'Seguridad de la detección',
  'Seguridad de la lectura',
  'Tiene foto',
] as const

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** `YYYY-MM-DD HH:mm:ss` en hora local. */
export function formatLocalDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Escapa una celda; una que empiece como fórmula se neutraliza para que Excel no la ejecute. */
export function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Resultado que lleva en el CSV un vehículo que cruzó sin que se leyera su patente. */
export const NO_PLATE_CSV_RESULT = 'Vehículo sin patente leída'

function attemptCells(attempt: AccessAttempt, now: Date): string[] {
  const summary = getVehicleSummary(attempt, now)
  return [
    formatLocalDateTime(attempt.createdAt),
    getAttemptStatusMeta(attempt.decision, attempt.reason).label,
    attempt.detection.plate,
    summary.who,
    attempt.detection.cameraName ?? attempt.detection.cameraId,
    getDirectionLabel(getAttemptDirection(attempt)),
    attempt.reason ?? '',
    formatPercent(attempt.detection.det_confidence) ?? '',
    formatPercent(attempt.detection.ocr_confidence) ?? '',
    hasPlateImage(attempt.detection) ? 'Sí' : 'No',
  ]
}

/** Sin patente: la fila lleva fecha, cámara, sentido y si hay foto; el resto queda vacío (no hay quién ni qué leer). */
function crossingCells(crossing: VehicleCrossingItem): string[] {
  return [
    formatLocalDateTime(crossing.crossedAt),
    NO_PLATE_CSV_RESULT,
    '',
    '',
    crossing.cameraName ?? crossing.cameraId,
    getDirectionLabel(crossing.direction),
    '',
    '',
    '',
    crossing.hasSnapshot || crossing.hasFrame ? 'Sí' : 'No',
  ]
}

function timeOf(value: string): number {
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? 0 : time
}

/** Intentos y, si se piden, los vehículos sin patente leída, mezclados por hora (más nuevo primero). */
export function buildVehicleCsv(
  attempts: ReadonlyArray<AccessAttempt>,
  now: Date = new Date(),
  crossings: ReadonlyArray<VehicleCrossingItem> = [],
): string {
  const entries = [
    ...attempts.map((attempt) => ({ time: timeOf(attempt.createdAt), cells: attemptCells(attempt, now) })),
    ...crossings.map((crossing) => ({ time: timeOf(crossing.crossedAt), cells: crossingCells(crossing) })),
  ]
  // Orden estable: con la misma hora cada lista conserva su orden.
  if (crossings.length > 0) entries.sort((a, b) => b.time - a.time)
  const lines = [VEHICLE_CSV_HEADERS as ReadonlyArray<string>, ...entries.map((entry) => entry.cells)].map((row) => row.map(escapeCsvCell).join(','))
  return `${BOM}${lines.join('\r\n')}\r\n`
}
