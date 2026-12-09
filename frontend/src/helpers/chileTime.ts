/**
 * Hora de Chile (`America/Santiago`) calculada de forma explícita, sin depender de la zona del
 * navegador: el condominio vive en Chile aunque el dispositivo esté en otra zona, y el servidor
 * agrupa los días con esa misma zona. Las fechas `YYYY-MM-DD` ("claves de día") nunca se pasan por
 * `new Date('YYYY-MM-DD')`, que se lee como UTC y corre el día.
 */

export const CHILE_TIMEZONE = 'America/Santiago'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/

const PARTS_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: CHILE_TIMEZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

export interface ChileParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

export function chileParts(date: Date): ChileParts {
  const values: Record<string, number> = {}
  for (const part of PARTS_FORMAT.formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value)
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    second: values.second,
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Desfase de Chile respecto de UTC en ese instante, en ms (negativo: Chile va atrás de UTC). */
function chileOffsetMs(instant: number): number {
  const p = chileParts(new Date(instant))
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return wall - (instant - (((instant % 1000) + 1000) % 1000))
}

/** Día de Chile (`YYYY-MM-DD`) en el que cae un instante. */
export function chileDayKey(date: Date): string {
  const p = chileParts(date)
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`
}

export function isDayKey(value: string): boolean {
  const match = DAY_KEY.exec(value)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function parseDayKey(key: string): { year: number; month: number; day: number } {
  const match = DAY_KEY.exec(key)
  if (!match) throw new RangeError(`Clave de día inválida: ${key}`)
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** Suma días de calendario a una clave de día (sin pasar por la zona del navegador). */
export function addDaysToKey(key: string, days: number): string {
  const { year, month, day } = parseDayKey(key)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

/** Días de calendario entre dos claves (`to - from`; el mismo día da 0). */
export function daysBetweenKeys(from: string, to: string): number {
  const a = parseDayKey(from)
  const b = parseDayKey(to)
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS)
}

/**
 * Primer instante de un día de Chile. En el cambio de hora de septiembre la medianoche no existe
 * (el reloj salta de 24:00 a 01:00): el día empieza en el primer instante que ya es de ese día.
 */
export function startOfChileDay(key: string): Date {
  const { year, month, day } = parseDayKey(key)
  const wall = Date.UTC(year, month - 1, day)
  let instant = wall - chileOffsetMs(wall)
  instant = wall - chileOffsetMs(instant)
  while (chileDayKey(new Date(instant)) < key) instant += HOUR_MS
  while (chileDayKey(new Date(instant - HOUR_MS)) >= key) instant -= HOUR_MS
  return new Date(instant)
}

/** Último milisegundo de un día de Chile. */
export function endOfChileDay(key: string): Date {
  return new Date(startOfChileDay(addDaysToKey(key, 1)).getTime() - 1)
}

/** `HH:mm` en hora de Chile; vacío si la fecha no es válida. */
export function formatChileClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const p = chileParts(date)
  return `${pad(p.hour)}:${pad(p.minute)}`
}

/** `YYYY-MM-DD HH:mm:ss` en hora de Chile (para el CSV); vacío si la fecha no es válida. */
export function formatChileDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const p = chileParts(date)
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
}
