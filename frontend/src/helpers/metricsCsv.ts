import type { CrossingReadBy } from '@/types/vehicleCrossing'
import type { GateResponseExportRow, PlateReadRateExportRow, ResponseTimeExportRow, ResponseOutcome } from '@/types/metrics'
import { formatChileDateTime } from './chileTime'
import { escapeCsvCell } from './traceCsv'

/**
 * CSV de las pasadas con tiempo medido del período: se abre bien en Excel (BOM UTF-8, comillas
 * escapadas, fechas en hora de Chile). Cada fila va fechada por el momento de la decisión, el mismo
 * con que los gráficos agrupan por día y por hora. La patente sale siempre enmascarada: así la entrega
 * el servidor y esta exportación no necesita (ni puede mostrar) la completa.
 */

const BOM = '﻿'

export const OUTCOME_LABELS: Record<ResponseOutcome, string> = {
  openedAlone: 'Abrió solo',
  waitedApproval: 'Esperó aprobación',
  notOpened: 'No se abrió',
  expired: 'Venció sin respuesta',
  other: 'Otro',
}

export function responseTimeCsvHeaders(): string[] {
  return [
    'ID de la pasada',
    'ID de la detección',
    'Fecha de decisión (hora de Chile)',
    'Fecha de detección (hora de Chile)',
    'Patente (enmascarada)',
    'Cámara',
    'Resultado',
    'Decisión del sistema',
    'Cómo se decidió',
    'Tiempo (ms)',
    'Tiempo (s)',
    'A tiempo (dentro de la meta)',
    'Seguridad de la detección (%)',
    'Seguridad de la lectura (%)',
  ]
}

/** Segundos con hasta dos decimales y punto (formato neutro para planillas): 1800 ms es '1.8'. */
function secondsCell(ms: number): string {
  return String(Math.round(ms / 10) / 100)
}

/** Entero de 0 a 100; vacío si no hay dato (el 0 se conserva). */
function confidenceCell(value: number | null): string {
  return value === null ? '' : String(Math.round(value * 100))
}

export function buildResponseTimeCsv(rows: ReadonlyArray<ResponseTimeExportRow>): string {
  const lines = [
    responseTimeCsvHeaders(),
    ...rows.map((row) => [
      row.attemptId,
      row.detectionId ?? '',
      formatChileDateTime(row.decidedAt),
      row.detectionCreatedAt ? formatChileDateTime(row.detectionCreatedAt) : '',
      row.plateMasked ?? '',
      row.cameraName ?? '',
      OUTCOME_LABELS[row.outcome],
      row.decision,
      row.method ?? '',
      String(row.responseTimeMs),
      secondsCell(row.responseTimeMs),
      row.withinTarget ? 'Sí' : 'No',
      confidenceCell(row.detConfidence),
      confidenceCell(row.ocrConfidence),
    ]),
  ].map((line) => line.map(escapeCsvCell).join(','))
  return `${BOM}${lines.join('\r\n')}\r\n`
}

/** Nombre del archivo: `pasadas_2026-12-01_a_2026-12-08.csv` (un solo día: `pasadas_2026-12-08.csv`). */
export function responseTimeCsvFilename(fromKey: string, toKey: string): string {
  return fromKey === toKey ? `pasadas_${fromKey}.csv` : `pasadas_${fromKey}_a_${toKey}.csv`
}

const READ_BY_LABELS: Record<CrossingReadBy, string> = {
  self: 'La leyó la misma cámara',
  other_camera: 'La leyó otra cámara',
  none: 'Sin patente leída',
}

export function plateReadCsvHeaders(): string[] {
  return [
    'ID del cruce',
    'Fecha del cruce (hora de Chile)',
    'Cámara que contó',
    'Sentido',
    'Cómo se leyó',
    'Cámara que leyó la patente',
    'Franja',
  ]
}

/** Un vehículo contado por fila: nunca lleva patente (la métrica no la necesita). */
export function buildPlateReadCsv(rows: ReadonlyArray<PlateReadRateExportRow>): string {
  const lines = [
    plateReadCsvHeaders(),
    ...rows.map((row) => [
      row.crossingId,
      formatChileDateTime(row.crossedAt),
      row.cameraName ?? '',
      row.direction === 'entry' ? 'Entrada' : 'Salida',
      READ_BY_LABELS[row.readBy],
      row.readingCameraName ?? '',
      row.daytime ? 'Diurno' : 'Nocturno',
    ]),
  ].map((line) => line.map(escapeCsvCell).join(','))
  return `${BOM}${lines.join('\r\n')}\r\n`
}

export function plateReadCsvFilename(fromKey: string, toKey: string): string {
  return fromKey === toKey ? `lectura_patentes_${fromKey}.csv` : `lectura_patentes_${fromKey}_a_${toKey}.csv`
}

function yesNoCell(value: boolean | null | undefined): string {
  if (value == null) return ''
  return value ? 'Sí' : 'No'
}

export function gateResponseCsvHeaders(): string[] {
  return [
    'ID de la pasada',
    'Cámara',
    'Apareció el vehículo (hora de Chile)',
    'El portón confirmó (hora de Chile)',
    'Total (ms)',
    'Total (s)',
    'Aparición a primera lectura (ms)',
    'Lectura a cruce (ms)',
    'Decisión (ms)',
    'Interlock y orden (ms)',
    'Confirmación del portón (ms)',
    'A tiempo (dentro de la meta)',
    'Cruzó la línea (hora de Chile)',
    'Desde el cruce (ms)',
    'Desde el cruce (s)',
    'A tiempo desde el cruce (dentro de la meta)',
  ]
}

export function buildGateResponseCsv(rows: ReadonlyArray<GateResponseExportRow>): string {
  const lines = [
    gateResponseCsvHeaders(),
    ...rows.map((row) => [
      row.attemptId,
      row.cameraName ?? '',
      formatChileDateTime(row.vehicleFirstSeenAt),
      formatChileDateTime(row.openConfirmedAt),
      String(row.totalMs),
      secondsCell(row.totalMs),
      String(row.appearToFirstReadMs),
      String(row.firstReadToEmitMs),
      String(row.emitToDecisionMs),
      String(row.decisionToOrderMs),
      String(row.orderToConfirmMs),
      row.withinTarget ? 'Sí' : 'No',
      // Sin cruce válido (o servidor sin actualizar) las celdas quedan vacías, nunca en 0 ni en "No".
      row.crossedAt ? formatChileDateTime(row.crossedAt) : '',
      String(row.crossingToConfirmMs ?? ''),
      row.crossingToConfirmMs == null ? '' : secondsCell(row.crossingToConfirmMs),
      yesNoCell(row.withinTargetSinceCrossing),
    ]),
  ].map((line) => line.map(escapeCsvCell).join(','))
  return `${BOM}${lines.join('\r\n')}\r\n`
}

export function gateResponseCsvFilename(fromKey: string, toKey: string): string {
  return fromKey === toKey ? `respuesta_porton_${fromKey}.csv` : `respuesta_porton_${fromKey}_a_${toKey}.csv`
}
