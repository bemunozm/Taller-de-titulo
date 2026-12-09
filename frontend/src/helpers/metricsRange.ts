import { addDaysToKey, chileDayKey, daysBetweenKeys, endOfChileDay, isDayKey, startOfChileDay } from './chileTime'

/**
 * Período de Métricas. Todo se calcula en hora de Chile (no en la del navegador): "Hoy" empieza en
 * la medianoche de Chile y un día elegido a mano abarca el día completo de Chile.
 */

export const METRICS_PRESETS = ['today', '7d', '30d', 'custom'] as const
export type MetricsPreset = (typeof METRICS_PRESETS)[number]

export const DEFAULT_METRICS_PRESET: MetricsPreset = '30d'

/** Tope del servidor para un período. */
export const METRICS_MAX_DAYS = 90

export const METRICS_PRESET_LABELS: Record<MetricsPreset, string> = {
  today: 'Hoy',
  '7d': '7 días',
  '30d': '30 días',
  custom: 'Otro',
}

const PRESET_DAYS: Record<Exclude<MetricsPreset, 'custom'>, number> = { today: 1, '7d': 7, '30d': 30 }

export interface MetricsRangeInput {
  preset: MetricsPreset
  /** `YYYY-MM-DD` (día de Chile); solo con `preset: 'custom'`. */
  from: string
  to: string
}

export type MetricsRangeResolution =
  | {
      ok: true
      /** ISO 8601 con zona, listos para el servidor. */
      from: string
      to: string
      /** Claves de día de Chile del primer y último día del período. */
      fromKey: string
      toKey: string
      days: number
      includesToday: boolean
    }
  | { ok: false; error: string }

export const METRICS_RANGE_ERRORS = {
  missing: 'Elige las dos fechas.',
  invalid: 'Revisa las fechas.',
  inverted: 'La fecha final es anterior a la inicial.',
  future: 'No puedes elegir fechas futuras.',
  tooLong: `Máximo ${METRICS_MAX_DAYS} días.`,
} as const

export function isMetricsPreset(value: unknown): value is MetricsPreset {
  return typeof value === 'string' && (METRICS_PRESETS as ReadonlyArray<string>).includes(value)
}

/** Período de la URL (`?range=&from=&to=`); sin valor válido, el de por defecto. */
export function readMetricsRange(params: URLSearchParams): MetricsRangeInput {
  const raw = params.get('range')
  const preset = isMetricsPreset(raw) ? raw : DEFAULT_METRICS_PRESET
  if (preset !== 'custom') return { preset, from: '', to: '' }
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  return { preset, from: isDayKey(from) ? from : '', to: isDayKey(to) ? to : '' }
}

/** Cambios de URL para un período; el valor por defecto se quita para dejarla corta. */
export function metricsRangeChanges(input: MetricsRangeInput): Record<'range' | 'from' | 'to', string | null> {
  const custom = input.preset === 'custom'
  return {
    range: input.preset === DEFAULT_METRICS_PRESET ? null : input.preset,
    from: custom && input.from ? input.from : null,
    to: custom && input.to ? input.to : null,
  }
}

/** Resuelve el período a instantes ISO. Un período "Otro" inválido devuelve el motivo para mostrarlo. */
export function resolveMetricsRange(input: MetricsRangeInput, now: Date = new Date()): MetricsRangeResolution {
  const todayKey = chileDayKey(now)

  if (input.preset !== 'custom') {
    const days = PRESET_DAYS[input.preset]
    const fromKey = addDaysToKey(todayKey, -(days - 1))
    return {
      ok: true,
      from: startOfChileDay(fromKey).toISOString(),
      to: now.toISOString(),
      fromKey,
      toKey: todayKey,
      days,
      includesToday: true,
    }
  }

  if (!input.from || !input.to) return { ok: false, error: METRICS_RANGE_ERRORS.missing }
  if (!isDayKey(input.from) || !isDayKey(input.to)) return { ok: false, error: METRICS_RANGE_ERRORS.invalid }
  if (input.to < input.from) return { ok: false, error: METRICS_RANGE_ERRORS.inverted }
  if (input.to > todayKey) return { ok: false, error: METRICS_RANGE_ERRORS.future }
  const days = daysBetweenKeys(input.from, input.to) + 1
  if (days > METRICS_MAX_DAYS) return { ok: false, error: METRICS_RANGE_ERRORS.tooLong }

  const includesToday = input.to === todayKey
  const start = startOfChileDay(input.from)
  // Hasta hoy el período llega a "ahora": el servidor no necesita un fin en el futuro.
  const end = includesToday ? now : endOfChileDay(input.to)
  // 90 días de calendario pueden pasar de 90 días reales si cruzan el cambio de hora de abril.
  if (end.getTime() - start.getTime() > METRICS_MAX_DAYS * 24 * 60 * 60 * 1000) {
    return { ok: false, error: METRICS_RANGE_ERRORS.tooLong }
  }
  return {
    ok: true,
    from: start.toISOString(),
    to: end.toISOString(),
    fromKey: input.from,
    toKey: input.to,
    days,
    includesToday,
  }
}

/** Error de un período "Otro" a medio elegir; nada mientras falten fechas (no es un error, es que aún no termina). */
export function customRangeError(from: string, to: string, now: Date = new Date()): string | null {
  if (!from || !to) return null
  const resolution = resolveMetricsRange({ preset: 'custom', from, to }, now)
  return resolution.ok ? null : resolution.error
}
