import { isDayKey } from './chileTime'
import type { MetricsPreset } from './metricsRange'

/** Formato de las cifras de Métricas: coma decimal chilena, punto de miles y sin jerga. */

const LOCALE = 'es-CL'

export function formatCount(value: number): string {
  return value.toLocaleString(LOCALE)
}

/** `96,4`: un decimal (el signo % lo pone quien lo muestra). */
export function formatRate(value: number): string {
  return value.toLocaleString(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}

/** `95`: la meta, sin decimales si es entera. */
export function formatTarget(value: number): string {
  return Number.isInteger(value) ? String(value) : formatRate(value)
}

/** Duración de una pasada: `1,8 s`, `11,2 s` o `1 min 5 s`. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return '–'
  if (ms < 100) return 'menos de 0,1 s'
  const seconds = ms / 1000
  if (seconds < 60) return `${formatRate(seconds)} s`
  let minutes = Math.floor(seconds / 60)
  let rest = Math.round(seconds - minutes * 60)
  if (rest === 60) {
    minutes += 1
    rest = 0
  }
  return rest === 0 ? `${formatCount(minutes)} min` : `${formatCount(minutes)} min ${rest} s`
}

/** Estadía de una visita: `40 min`, `2 h` o `1 h 40 min`. */
export function formatStay(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60)
  const rest = total % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** Porción de un total en porcentaje (0 a 100, con decimales); 0 si el total es 0. */
export function share(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0
}

const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] as const
const WEEKDAYS_LONG = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] as const
const MONTHS_LONG = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const

interface DayParts {
  weekday: number
  day: number
  month: number
}

/** Parte la clave `YYYY-MM-DD` sin crear una fecha local: el día no se corre. */
function dayParts(key: string): DayParts | null {
  if (!isDayKey(key)) return null
  const [year, month, day] = key.split('-').map(Number)
  return { weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(), day, month: month - 1 }
}

/** `9 nov`. */
export function formatDayShort(key: string): string {
  const parts = dayParts(key)
  return parts ? `${parts.day} ${MONTHS_SHORT[parts.month]}` : key
}

/** `vie 4 dic`. */
export function formatDayWithWeekday(key: string): string {
  const parts = dayParts(key)
  return parts ? `${WEEKDAYS_SHORT[parts.weekday]} ${parts.day} ${MONTHS_SHORT[parts.month]}` : key
}

/** `viernes 4 de diciembre` (para lectores de pantalla). */
export function formatDayLong(key: string): string {
  const parts = dayParts(key)
  return parts ? `${WEEKDAYS_LONG[parts.weekday]} ${parts.day} de ${MONTHS_LONG[parts.month]}` : key
}

/** `Lun`, `Mar`...: el nombre corto con mayúscula, para el mapa de horas. */
export function formatWeekdayShort(weekday: number): string {
  const name = WEEKDAYS_SHORT[weekday % 7]
  return name.charAt(0).toUpperCase() + name.slice(1)
}

export function formatWeekdayLong(weekday: number): string {
  const name = WEEKDAYS_LONG[weekday % 7]
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/** `08:00`. */
export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/** Subtítulo del período: "Hoy", "Últimos 7 días", "Del 1 oct al 8 dic". */
export function describeMetricsPeriod(preset: MetricsPreset, fromKey: string, toKey: string): string {
  if (preset === 'today') return 'Hoy'
  if (preset === '7d') return 'Últimos 7 días'
  if (preset === '30d') return 'Últimos 30 días'
  return fromKey === toKey ? formatDayShort(fromKey) : `Del ${formatDayShort(fromKey)} al ${formatDayShort(toKey)}`
}
