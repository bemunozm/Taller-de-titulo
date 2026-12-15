import { chileDayKey, formatChileClock } from '@/helpers/chileTime'
import { formatCount, formatDayShort, formatDayLong, formatDayWithWeekday, formatHour } from '@/helpers/metricsFormat'
import type { DayCount } from '@/types/home'

/** Textos y cifras de Inicio. Todos reciben `now` para poder probarse sin reloj. */

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`
}

/** `hace 20 s`, `hace 12 min`, `hace 2 h`, `hace 3 días`. Una fecha inválida o futura da `ahora`. */
export function formatAgo(iso: string, now: Date): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const elapsed = now.getTime() - then
  if (elapsed < 5 * SECOND_MS) return 'ahora'
  if (elapsed < MINUTE_MS) return `hace ${Math.floor(elapsed / SECOND_MS)} s`
  if (elapsed < HOUR_MS) return `hace ${Math.floor(elapsed / MINUTE_MS)} min`
  if (elapsed < DAY_MS) return `hace ${Math.floor(elapsed / HOUR_MS)} h`
  const days = Math.floor(elapsed / DAY_MS)
  return days === 1 ? 'hace 1 día' : `hace ${days} días`
}

/** `Hace 12 min`: lo mismo con mayúscula inicial, para abrir una frase. */
export function formatAgoCapitalized(iso: string, now: Date): string {
  const text = formatAgo(iso, now)
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** `15:20` si es de hoy (hora de Chile); si no, `8 dic 15:20`. */
export function formatSinceMoment(iso: string, now: Date): string {
  const clock = formatChileClock(iso)
  if (!clock) return ''
  const key = chileDayKey(new Date(iso))
  return key === chileDayKey(now) ? clock : `${formatDayShort(key)} ${clock}`
}

/** `desde las 15:20` (hoy) o `desde el 8 dic 15:20`; vacío si no se sabe. */
export function formatSinceText(iso: string | null | undefined, now: Date): string {
  if (!iso) return ''
  const moment = formatSinceMoment(iso, now)
  if (!moment) return ''
  return /^\d{2}:\d{2}$/.test(moment) ? `desde las ${moment}` : `desde el ${moment}`
}

/** `a las 14:48` si es de hoy (hora de Chile); si no, `el 8 dic a las 14:48`. Vacío si la fecha no es válida. */
export function formatAtMoment(iso: string, now: Date): string {
  const clock = formatChileClock(iso)
  if (!clock) return ''
  const key = chileDayKey(new Date(iso))
  return key === chileDayKey(now) ? `a las ${clock}` : `el ${formatDayShort(key)} a las ${clock}`
}

/** Cuenta regresiva corta: `40 s`, `2 min 5 s`; `0 s` si ya pasó. */
export function formatCountdown(iso: string, now: Date): string {
  const target = Date.parse(iso)
  if (Number.isNaN(target)) return ''
  const seconds = Math.max(0, Math.ceil((target - now.getTime()) / SECOND_MS))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`
}

/** `Actualizado hace 20 s` (o `Actualizado ahora`). */
export function formatUpdated(updatedAt: number, now: Date): string {
  if (updatedAt <= 0) return ''
  const ago = formatAgo(new Date(updatedAt).toISOString(), now)
  return ago === 'ahora' ? 'Actualizado ahora' : `Actualizado ${ago}`
}

/** `08:00 a 09:00 · 31 pasos`. */
export function formatPeak(peak: { hour: number; passes: number }): string {
  return `${formatHour(peak.hour)} a ${formatHour((peak.hour + 1) % 24)} · ${plural(peak.passes, 'paso', 'pasos')}`
}

/** `5 hoy · 2 sin revisar`; sin alertas, `Ninguna hoy`. */
export function formatAnomaliesToday(anomalies: { total: number; open: number }): string {
  if (anomalies.total === 0 && anomalies.open === 0) return 'Ninguna hoy'
  const parts = [`${formatCount(anomalies.total)} hoy`]
  if (anomalies.open > 0) parts.push(`${formatCount(anomalies.open)} sin revisar`)
  return parts.join(' · ')
}

/** `1 h 20 min`: la estadía habitual de una visita. */
export function formatStayMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  const hours = Math.floor(total / 60)
  const rest = total % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

export interface WeekBar {
  date: string
  passes: number
  /** `mié`, y `hoy` para el último día. */
  label: string
  /** Altura de la barra de 0 a 1 (con un piso para que un día con pocos pasos siga viéndose). */
  ratio: number
  isToday: boolean
  /** `viernes 5 de diciembre` (y `(hasta ahora)` hoy): para lectores de pantalla. */
  dayLong: string
}

const MIN_BAR_RATIO = 0.04

/** Barras de los últimos días: la última es hoy (cifra parcial). */
export function buildWeekBars(days: ReadonlyArray<DayCount>): WeekBar[] {
  const max = days.reduce((highest, day) => Math.max(highest, day.passes), 0)
  return days.map((day, index) => {
    const isToday = index === days.length - 1
    const weekday = formatDayWithWeekday(day.date).split(' ')[0]
    const ratio = max === 0 ? 0 : Math.max(day.passes / max, day.passes > 0 ? MIN_BAR_RATIO : 0)
    return {
      date: day.date,
      passes: day.passes,
      label: isToday ? 'hoy' : weekday,
      ratio,
      isToday,
      dayLong: `${formatDayLong(day.date)}${isToday ? ' (hasta ahora)' : ''}`,
    }
  })
}

/** `ayer a esta hora: 1`. */
export function formatYesterdaySameTime(value: number): string {
  return `ayer a esta hora: ${formatCount(value)}`
}

/** `Condominio San Lorenzo`; si el nombre ya empieza con "Condominio" no se repite; sin nombre, `null`. */
export function condominiumPlace(name: string | null | undefined): string | null {
  const trimmed = name?.trim()
  if (!trimmed) return null
  return trimmed.toLowerCase().startsWith('condominio ') ? trimmed : `Condominio ${trimmed}`
}
