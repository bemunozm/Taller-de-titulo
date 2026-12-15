import { toLocalIsoDate } from './download'
import { resolveRange, type RangeResolution } from './traceRange'

/**
 * Período de Auditoría y de Registros técnicos: Hoy, Ayer, 7 días, 30 días u otro
 * (dos fechas). Todo se calcula en la hora LOCAL del navegador y se envía como ISO 8601.
 */

export const RECORDS_RANGE_PRESETS = ['today', 'yesterday', '7d', '30d', 'custom'] as const
export type RecordsPreset = (typeof RECORDS_RANGE_PRESETS)[number]

/** Lo más que se consulta de una vez (mismo tope que Trazabilidad). */
export const RECORDS_MAX_RANGE_DAYS = 90

export const RECORDS_RANGE_LABELS: Record<RecordsPreset, string> = {
  today: 'Hoy',
  yesterday: 'Ayer',
  '7d': '7 días',
  '30d': '30 días',
  custom: 'Otro',
}

export interface RecordsRangeInput {
  preset: RecordsPreset
  /** `YYYY-MM-DD` local; solo con `preset: 'custom'`. */
  from: string
  to: string
}

export function isRecordsPreset(value: unknown): value is RecordsPreset {
  return typeof value === 'string' && (RECORDS_RANGE_PRESETS as ReadonlyArray<string>).includes(value)
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

function startOfDay(date: Date, daysBack: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBack, 0, 0, 0, 0)
}

function endOfDay(date: Date, daysBack: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBack, 23, 59, 59, 999)
}

/** Rango en ISO para el servidor, o el motivo por el que un rango personalizado no sirve. */
export function resolveRecordsRange(input: RecordsRangeInput, now: Date = new Date()): RangeResolution {
  switch (input.preset) {
    case 'today':
      return { ok: true, from: startOfDay(now, 0).toISOString(), to: endOfDay(now, 0).toISOString(), days: 1 }
    case 'yesterday':
      return { ok: true, from: startOfDay(now, 1).toISOString(), to: endOfDay(now, 1).toISOString(), days: 1 }
    case '7d':
      return { ok: true, from: startOfDay(now, 6).toISOString(), to: endOfDay(now, 0).toISOString(), days: 7 }
    case '30d':
      return { ok: true, from: startOfDay(now, 29).toISOString(), to: endOfDay(now, 0).toISOString(), days: 30 }
    case 'custom':
      return resolveRange({ preset: 'custom', from: input.from, to: input.to }, now)
  }
}

/** ¿El período llega hasta hoy? Solo entonces tiene sentido avisar de registros nuevos. */
export function rangeIncludesToday(input: RecordsRangeInput, now: Date = new Date()): boolean {
  if (input.preset === 'yesterday') return false
  if (input.preset !== 'custom') return true
  const to = input.to || input.from
  return to !== '' && to >= toLocalIsoDate(now)
}

/** Período personalizado de los últimos `days` días (hoy incluido), con fechas locales. */
export function lastDaysRange(days: number, now: Date = new Date()): RecordsRangeInput {
  return { preset: 'custom', from: toLocalIsoDate(startOfDay(now, days - 1)), to: toLocalIsoDate(now) }
}

function parseInputDate(value: string): Date | null {
  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return null
  return new Date(year, month - 1, day)
}

function dayAndMonth(date: Date): string {
  return `${date.getDate()} de ${MONTHS[date.getMonth()]}`
}

/**
 * Texto bajo el título que dice qué período se mira:
 * "Últimos 7 días · del 2 al 8 de diciembre", "Hoy · martes 8 de diciembre".
 */
export function describeRecordsRange(input: RecordsRangeInput, now: Date = new Date()): string {
  const resolution = resolveRecordsRange(input, now)
  if (!resolution.ok) return ''
  const start = new Date(resolution.from)
  const end = new Date(resolution.to)

  if (input.preset === 'today' || input.preset === 'yesterday') {
    const day = `${WEEKDAYS[start.getDay()]} ${dayAndMonth(start)}`
    return `${input.preset === 'today' ? 'Hoy' : 'Ayer'} · ${day}`
  }

  const custom = input.preset === 'custom'
  const first = custom ? (parseInputDate(input.from || input.to) ?? start) : start
  const last = custom ? (parseInputDate(input.to || input.from) ?? end) : end
  const sameDay = first.getTime() === last.getTime()
  let span: string
  if (sameDay) span = dayAndMonth(first)
  else if (first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()) span = `del ${first.getDate()} al ${dayAndMonth(last)}`
  else span = `del ${dayAndMonth(first)} al ${dayAndMonth(last)}`

  if (custom) return span.replace(/^./, (letter) => letter.toUpperCase())
  return `Últimos ${resolution.days} días · ${span}`
}

const SHORT_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/**
 * Rango propio en pocas letras para el botón "Otro": "11 sep – 9 dic", o "15 – 30 oct" dentro de un mes. Suma el año solo a la
 * fecha que no es del año en curso. Con un rango sin fechas o ilegible devuelve `null`.
 */
export function shortCustomRange(input: RecordsRangeInput, now: Date = new Date()): string | null {
  if (input.preset !== 'custom') return null
  const first = parseInputDate(input.from || input.to)
  const last = parseInputDate(input.to || input.from)
  if (!first || !last) return null
  const label = (date: Date) => {
    const base = `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`
    return date.getFullYear() === now.getFullYear() ? base : `${base} ${date.getFullYear()}`
  }
  if (first.getTime() === last.getTime()) return label(first)
  if (first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()) return `${first.getDate()} – ${label(last)}`
  return `${label(first)} – ${label(last)}`
}
