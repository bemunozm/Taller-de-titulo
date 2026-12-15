import { formatClock } from '@/helpers/visitsView'
import type { VehiclePassageDirection } from '@/types/index'

/** Textos de fechas y pasos de la vista de vehículos. Todo recibe `now` para poder probarse sin reloj. */

type DateLike = Date | string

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

function toDate(value: DateLike): Date {
  return value instanceof Date ? value : new Date(value)
}

function dayIndex(date: Date): number {
  return Math.round(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 86_400_000)
}

/** "Hoy", "Ayer" o "2 dic" (con el año si no es el actual). */
function describeDay(date: Date, now: Date): string {
  const diff = dayIndex(date) - dayIndex(now)
  if (diff === 0) return 'Hoy'
  if (diff === -1) return 'Ayer'
  const base = `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`
  return date.getFullYear() === now.getFullYear() ? base : `${base} ${date.getFullYear()}`
}

/**
 * Momento de un paso: "Hoy, 18:04", "Ayer, 21:15", "2 dic, 11:30". En `compact`
 * (celular) un paso que no es de hoy ni de ayer va solo con el día: "2 dic".
 * Una fecha inválida es "".
 */
export function formatPassageMoment(value: DateLike, now: Date, compact = false): string {
  const date = toDate(value)
  if (Number.isNaN(date.getTime())) return ''
  const day = describeDay(date, now)
  if (compact && day !== 'Hoy' && day !== 'Ayer') return day
  return `${day}, ${formatClock(date)}`
}

export function getPassageDirectionLabel(direction: VehiclePassageDirection): string {
  if (direction === 'entry') return 'Entró'
  if (direction === 'exit') return 'Salió'
  return 'Pasó'
}

/** "Registrado hoy", "Registrado ayer" o "Registrado el 3 dic". */
export function formatRegisteredOn(value: DateLike, now: Date): string {
  const date = toDate(value)
  if (Number.isNaN(date.getTime())) return ''
  const day = describeDay(date, now)
  if (day === 'Hoy') return 'Registrado hoy'
  if (day === 'Ayer') return 'Registrado ayer'
  return `Registrado el ${day}`
}

/** "12 de marzo", con el año si no es el actual. */
export function formatCalendarDate(value: DateLike, now: Date): string {
  const date = toDate(value)
  if (Number.isNaN(date.getTime())) return ''
  const base = `${date.getDate()} de ${MONTHS_LONG[date.getMonth()]}`
  return date.getFullYear() === now.getFullYear() ? base : `${base} de ${date.getFullYear()}`
}

/**
 * Línea de pie del panel: "Registrado el 12 de marzo" y, si se tocó después,
 * " · editado el 3 de noviembre". Un vehículo editado el mismo día no repite la fecha.
 */
export function formatVehicleMeta(createdAt: DateLike, updatedAt: DateLike, now: Date): string {
  const created = formatCalendarDate(createdAt, now)
  if (!created) return ''
  const updated = toDate(updatedAt)
  const sameDay = Number.isNaN(updated.getTime()) || dayIndex(updated) === dayIndex(toDate(createdAt))
  return sameDay ? `Registrado el ${created}` : `Registrado el ${created} · editado el ${formatCalendarDate(updated, now)}`
}
