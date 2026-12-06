import { toLocalIsoDate } from './download'
import { dateInputToIso } from './pedestrianPassage'

/**
 * Rangos de fechas de Trazabilidad. Todo se calcula en la hora LOCAL del
 * navegador (nunca `new Date('YYYY-MM-DD')`, que se lee como UTC y corre el
 * día en Chile) y se envía al servidor como ISO 8601.
 */

export const RANGE_PRESETS = ['today', '2days', '7days', '30days', 'custom'] as const
export type RangePreset = (typeof RANGE_PRESETS)[number]

/** "Hoy y ayer": lo que más se mira al llegar. */
export const DEFAULT_RANGE_PRESET: RangePreset = '2days'

/** El servidor guarda registros 90 días: un rango más largo no tiene datos. */
export const MAX_RANGE_DAYS = 90

export const RANGE_LABELS: Record<RangePreset, string> = {
  today: 'Hoy',
  '2days': 'Hoy y ayer',
  '7days': 'Últimos 7 días',
  '30days': 'Últimos 30 días',
  custom: 'Elegir fechas',
}

const PRESET_DAYS: Record<Exclude<RangePreset, 'custom'>, number> = {
  today: 1,
  '2days': 2,
  '7days': 7,
  '30days': 30,
}

export function isRangePreset(value: unknown): value is RangePreset {
  return typeof value === 'string' && (RANGE_PRESETS as ReadonlyArray<string>).includes(value)
}

export interface RangeInput {
  preset: RangePreset
  /** `YYYY-MM-DD` local; solo con `preset: 'custom'`. */
  from: string
  to: string
}

export type RangeResolution =
  | { ok: true; from: string; to: string; days: number }
  | { ok: false; error: string }

const DAY_MS = 24 * 60 * 60 * 1000

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0)
}

function endOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999)
}

/** Días de calendario que cubre el rango (ambos extremos incluidos). */
function countDays(start: Date, end: Date): number {
  return Math.round((startOfLocalDay(end).getTime() - startOfLocalDay(start).getTime()) / DAY_MS) + 1
}

/** Valor de un `<input type="date">` de hoy. */
export function todayInputValue(now: Date = new Date()): string {
  return toLocalIsoDate(now)
}

/**
 * Rango en ISO para el servidor. Un rango personalizado inválido (invertido,
 * de más de 90 días o sin fechas) devuelve el motivo para mostrarlo.
 */
export function resolveRange(input: RangeInput, now: Date = new Date()): RangeResolution {
  if (input.preset !== 'custom') {
    const days = PRESET_DAYS[input.preset]
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1), 0, 0, 0, 0)
    return { ok: true, from: start.toISOString(), to: endOfLocalDay(now).toISOString(), days }
  }

  const fromValue = input.from || input.to
  const toValue = input.to || input.from
  const from = dateInputToIso(fromValue, 'start')
  const to = dateInputToIso(toValue, 'end')
  if (!from || !to) return { ok: false, error: 'Elige las fechas del rango.' }
  if (from > to) return { ok: false, error: 'La fecha "Desde" es posterior a "Hasta".' }
  const days = countDays(new Date(from), new Date(to))
  if (days > MAX_RANGE_DAYS) return { ok: false, error: `El rango máximo es de ${MAX_RANGE_DAYS} días.` }
  return { ok: true, from, to, days }
}

/** Texto de la etiqueta del rango; con fechas elegidas las muestra ("1 dic – 5 dic"). */
export function describeRange(input: RangeInput): string {
  if (input.preset !== 'custom') return RANGE_LABELS[input.preset]
  const fromValue = input.from || input.to
  const toValue = input.to || input.from
  if (!fromValue) return RANGE_LABELS.custom
  const short = (value: string) => {
    const [, month, day] = value.split('-')
    return `${Number(day)}/${Number(month)}`
  }
  return fromValue === toValue ? short(fromValue) : `${short(fromValue)} – ${short(toValue)}`
}
