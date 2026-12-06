import { formatClock, formatLongDate } from './visitsView'

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** `HH:mm:ss` en hora local; vacío si la fecha no es válida. */
export function formatClockSeconds(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** "Sábado 5 de diciembre, 18:04:12"; `null` si la fecha no es válida. */
export function formatMoment(value: string, withSeconds = true): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${formatLongDate(date)}, ${withSeconds ? formatClockSeconds(value) : formatClock(date)}`
}

/** Texto de apoyo "Mostrando 9 de 128". */
export function describeShown(shown: number, total: number): string {
  return `Mostrando ${shown} de ${total}`
}

/**
 * Cabecera de un grupo por día: "HOY · SÁBADO 5 DE DICIEMBRE", "AYER · VIERNES 4 DE
 * DICIEMBRE" o solo la fecha. `key` es el día local `YYYY-MM-DD`; `heading` el que
 * entrega `groupVisitsByDay` ("Hoy", "Ayer" o la fecha larga).
 */
export function traceDayHeading(key: string, heading: string): string {
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  const long = formatLongDate(date)
  const text = heading === 'Hoy' || heading === 'Ayer' ? `${heading} · ${long}` : long
  return text.toLocaleUpperCase('es-CL')
}
