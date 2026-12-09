import type { ResponseTimeExportRow, ResponseOutcome } from '@/types/metrics'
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
