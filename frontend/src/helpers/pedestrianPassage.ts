import type { DirectionLine } from '@/types/index'
import type { PedestrianDirection } from '@/types/pedestrianPassage'

/** Pestaña "Personas" de Trazabilidad. */
export const PEDESTRIAN_PASSAGES_LIST_PATH = '/traceability?tab=people'

/** Ruta del detalle de un paso (con su foto). */
export function pedestrianPassageDetailPath(id: string): string {
  return `/traceability/people/${encodeURIComponent(id)}`
}

export interface PedestrianDirectionMeta {
  label: string
  /** Frase para el detalle y los lectores de pantalla. */
  sentence: string
  color: 'emerald' | 'sky'
}

const DIRECTION_META: Record<PedestrianDirection, PedestrianDirectionMeta> = {
  entry: { label: 'Entró', sentence: 'Una persona entró al condominio', color: 'emerald' },
  exit: { label: 'Salió', sentence: 'Una persona salió del condominio', color: 'sky' },
}

export const PEDESTRIAN_DIRECTIONS: ReadonlyArray<PedestrianDirection> = ['entry', 'exit']

export function pedestrianDirectionMeta(direction: PedestrianDirection): PedestrianDirectionMeta {
  return DIRECTION_META[direction]
}

/** Fecha y hora local legibles; `null` si el texto no es una fecha válida. */
export function formatCrossedAt(value: string, options: Intl.DateTimeFormatOptions = {}): string | null {
  const date = new Date(value)
  if (value === '' || Number.isNaN(date.getTime())) return null
  return date.toLocaleString('es-CL', { dateStyle: 'long', timeStyle: 'medium', ...options })
}

export interface DayRange {
  /** ISO 8601 (UTC) del primer instante del día local. */
  from: string
  /** ISO 8601 (UTC) del último milisegundo del día local. */
  to: string
}

/** Inicio y fin del día en la zona horaria del navegador (el día de `now`). */
export function localDayRange(now: Date = new Date()): DayRange {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)
  return { from: start.toISOString(), to: end.toISOString() }
}

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Convierte el valor de un `<input type="date">` (`YYYY-MM-DD`, día local) en un
 * ISO 8601: el inicio del día para `from` y su último milisegundo para `to`.
 * Devuelve `undefined` si está vacío o no es una fecha real.
 */
export function dateInputToIso(value: string, edge: 'start' | 'end'): string | undefined {
  const match = DATE_INPUT.exec(value)
  if (!match) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  const date =
    edge === 'start' ? new Date(year, month, day, 0, 0, 0, 0) : new Date(year, month, day, 23, 59, 59, 999)
  // Rechaza fechas que el calendario corrige (31 de febrero → marzo).
  if (Number.isNaN(date.getTime()) || date.getMonth() !== month || date.getDate() !== day) return undefined
  return date.toISOString()
}

/** `true` si ambos extremos existen y el inicio cae después del fin. */
export function isInvertedDateRange(fromValue: string, toValue: string): boolean {
  const from = dateInputToIso(fromValue, 'start')
  const to = dateInputToIso(toValue, 'end')
  return from !== undefined && to !== undefined && from > to
}

/** Cantidad de filas por página del registro de personas. */
export const PEDESTRIAN_PAGE_SIZE = 20

// --- Línea de paso (editor de la cámara) ---

/** Resumen de la línea en el panel del editor. */
export function describePassageLine(line: DirectionLine | null | undefined): string {
  if (!line) return 'Sin línea de paso: en esta cámara no se registran las personas que entran o salen.'
  return 'Línea de paso definida: la flecha celeste apunta hacia afuera del condominio.'
}

/** Explicación de la línea de paso para quien no es técnico. */
export const PASSAGE_LINE_HELP =
  'Dibuja la línea sobre la puerta o el portón, de lado a lado. Cada persona que la cruza queda en el registro con su foto, la hora y si entró o salió. No se identifica a nadie.'

/** Qué significa cruzar la línea según el lado de la flecha ("afuera"). */
export const PASSAGE_LINE_DIRECTIONS: ReadonlyArray<{ label: string; meaning: string }> = [
  { label: 'Cruza hacia donde apunta la flecha (afuera)', meaning: 'Salió' },
  { label: 'Cruza en sentido contrario (hacia adentro)', meaning: 'Entró' },
]
