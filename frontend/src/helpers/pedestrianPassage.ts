import type { DirectionLine } from '@/types/index'
import type { PedestrianDirection } from '@/types/pedestrianPassage'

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

export function pedestrianDirectionMeta(direction: PedestrianDirection): PedestrianDirectionMeta {
  return DIRECTION_META[direction]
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
