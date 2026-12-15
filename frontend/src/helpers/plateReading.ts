/**
 * Lectura de una patente letra por letra, desde el `meta` que guarda el worker
 * (`char_confidences` y `track`). Sin ninguno de los dos no hay nada que mostrar.
 */

/** Bajo este valor el worker también desconfía de una letra (`LOW_CHAR_CONFIDENCE`). */
export const DOUBTFUL_CHAR_CONFIDENCE = 0.6

export interface PlateLetter {
  char: string
  /** Confianza 0-1 de esa letra; `null` si el servidor no la entregó. */
  confidence: number | null
  doubtful: boolean
}

export interface PlateReadingData {
  letters: PlateLetter[]
  /** "Coincidió en 7 de 8 lecturas."; `null` si no hay datos del seguimiento. */
  agreement: string | null
  /** "Todas las letras se leyeron bien." / "La letra marcada se leyó con dudas." */
  verdict: string | null
  doubtfulCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toConfidences(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const numbers = value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
  return numbers.length === value.length ? numbers : null
}

function toPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
}

function describeAgreement(track: unknown): string | null {
  if (!isRecord(track)) return null
  const votes = toPositiveInt(track.votes)
  const reads = toPositiveInt(track.reads)
  if (votes === null || reads === null || reads === 0) return null
  return `Coincidió en ${votes} de ${reads} lecturas.`
}

export function getPlateReading(plate: string | null | undefined, meta: unknown): PlateReadingData | null {
  const text = (plate ?? '').trim()
  if (text === '' || !isRecord(meta)) return null

  const confidences = toConfidences(meta.char_confidences)
  const agreement = describeAgreement(meta.track)
  if (!confidences && !agreement) return null

  // Las confianzas describen el texto leído por el OCR: solo se alinean si el largo coincide.
  // Si la patente final se corrigió y cambió de largo, no se marca ninguna letra (no se sabría cuál es cuál).
  const sameLength = confidences !== null && confidences.length === text.length
  const usable = sameLength ? confidences : null

  const letters: PlateLetter[] = Array.from(text).map((char, index) => {
    const confidence = usable ? usable[index] : null
    return { char, confidence, doubtful: confidence !== null && confidence < DOUBTFUL_CHAR_CONFIDENCE }
  })
  const doubtfulCount = letters.filter((letter) => letter.doubtful).length

  let verdict: string | null = null
  if (usable) {
    if (doubtfulCount === 0) verdict = 'Todas las letras se leyeron bien.'
    else if (doubtfulCount === 1) verdict = 'La letra marcada se leyó con dudas.'
    else verdict = 'Las letras marcadas se leyeron con dudas.'
  }

  return { letters, agreement, verdict, doubtfulCount }
}
