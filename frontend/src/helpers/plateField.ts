import { isChileanCarPlate } from '@/helpers/visitsView'

/** Lo que el servidor acepta: 2 a 16 letras o números. */
export const PLATE_MIN_LENGTH = 2
export const PLATE_MAX_LENGTH = 16
/** Cuántos espacios dibuja el campo mientras se escribe una patente de auto. */
export const PLATE_SLOTS = 6

export type PlateStatusKind = 'empty' | 'typing' | 'valid' | 'uncommon' | 'duplicate' | 'error' | 'locked'
export type PlateTone = 'neutral' | 'success' | 'warning' | 'danger'

export interface PlateStatus {
  kind: PlateStatusKind
  tone: PlateTone
  message: string
}

export interface PlateStatusInput {
  /** Patente ya normalizada (A-Z y 0-9). */
  value: string
  /** El campo tiene el foco: una patente corta todavía se está escribiendo. */
  focused: boolean
  locked?: boolean
  lockedHint?: string
  /** La patente ya está registrada (409 del servidor). */
  duplicate?: boolean
  /** Error del formulario (p. ej. al guardar con menos de 2 caracteres). */
  error?: string
}

export const UNCOMMON_PLATE_MESSAGE = 'Formato poco común. Si es una moto o una patente extranjera, puedes guardarla.'
export const DUPLICATE_PLATE_MESSAGE = 'Ya está registrada'

/** Texto de "faltan N caracteres" para completar una patente de auto de seis. */
function missingMessage(length: number): string {
  if (length < PLATE_MIN_LENGTH) return 'Escribe al menos 2 caracteres'
  const missing = PLATE_SLOTS - length
  return missing === 1 ? 'Falta 1 carácter' : `Faltan ${missing} caracteres`
}

/**
 * Estado del campo de patente: lo que se muestra bajo la patente dibujada. Una patente poco común
 * (moto, extranjera) solo avisa: nunca bloquea el guardado.
 */
export function getPlateStatus({ value, focused, locked, lockedHint, duplicate, error }: PlateStatusInput): PlateStatus {
  if (locked) return { kind: 'locked', tone: 'neutral', message: lockedHint ?? '' }
  if (duplicate) return { kind: 'duplicate', tone: 'danger', message: DUPLICATE_PLATE_MESSAGE }
  if (error) return { kind: 'error', tone: 'danger', message: error }
  if (value === '') return { kind: 'empty', tone: 'neutral', message: 'Sin guiones ni espacios' }
  if (isChileanCarPlate(value)) return { kind: 'valid', tone: 'success', message: 'Formato chileno' }
  if (value.length < PLATE_SLOTS && (focused || value.length < PLATE_MIN_LENGTH)) {
    return { kind: 'typing', tone: 'neutral', message: missingMessage(value.length) }
  }
  return { kind: 'uncommon', tone: 'warning', message: UNCOMMON_PLATE_MESSAGE }
}

export interface PlateSlot {
  /** Carácter, o "" para un espacio que espera. */
  char: string
  /** Punto separador antes de este espacio. */
  dotBefore: boolean
}

/**
 * Qué dibuja la patente: con el foco y menos de seis caracteres, seis espacios con los puntos en su
 * sitio; con seis exactos, `KJ·TR·42`; en cualquier otro caso (moto, extranjera, ya sin el foco) los
 * caracteres tal cual, sin rellenar.
 */
export function getPlateSlots(value: string, focused: boolean): PlateSlot[] {
  const chars = [...value]
  const slotted = chars.length === PLATE_SLOTS || (chars.length < PLATE_SLOTS && (focused || chars.length === 0))
  if (!slotted) return chars.map((char) => ({ char, dotBefore: false }))
  return Array.from({ length: PLATE_SLOTS }, (_, index) => ({
    char: chars[index] ?? '',
    dotBefore: index === 2 || index === 4,
  }))
}
