import { normalizeShortCode, SHORT_CODE_LENGTH } from '@/helpers/shortCode'

/** Solo un código con guion y bordes limpios: así "Código: K7MQ-2RX9" se lee sin confundirlo con palabras. */
const HYPHENATED = /(?<![A-Za-z0-9])[A-Za-z0-9]{4}-[A-Za-z0-9]{4}(?![A-Za-z0-9])/g
const BARE = /(?<![A-Za-z0-9])[A-Za-z0-9]{8}(?![A-Za-z0-9])/g

/** Códigos completos del alfabeto que aparecen en el texto; sin repetidos. */
function candidates(text: string, pattern: RegExp): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(pattern)) {
    const upper = match[0].toUpperCase().replace('-', '')
    if (normalizeShortCode(upper).length === SHORT_CODE_LENGTH) found.add(upper)
  }
  return [...found]
}

/**
 * Lo tecleado: solo caracteres del alfabeto (el resto se ignora), hasta 8, en mayúsculas.
 */
export function typedCode(raw: string): string {
  return normalizeShortCode(raw).slice(0, SHORT_CODE_LENGTH)
}

/**
 * Código dentro de un texto pegado (con o sin guion, espacios o minúsculas; también dentro de un mensaje como
 * "Código: K7MQ-2RX9"). `null` si no hay un código inequívoco: dos códigos distintos en el texto es ambiguo.
 */
export function extractCode(text: string): string | null {
  for (const pattern of [HYPHENATED, BARE]) {
    const found = candidates(text, pattern)
    if (found.length === 1) return found[0]
    if (found.length > 1) return null
  }
  const whole = normalizeShortCode(text)
  return whole.length > 0 && whole.length <= SHORT_CODE_LENGTH ? whole : null
}

/**
 * Resultado de pegar `text` sobre `current`: el código encontrado, o el texto sumado si es corto y cabe
 * (la segunda mitad pegada aparte); `null` si no se pudo leer un código.
 */
export function applyPaste(current: string, text: string): string | null {
  const extracted = extractCode(text)
  if (extracted === null) return null
  if (extracted.length === SHORT_CODE_LENGTH) return extracted
  const combined = current + extracted
  return combined.length <= SHORT_CODE_LENGTH ? combined : null
}

export function isCompleteCode(code: string): boolean {
  return code.length === SHORT_CODE_LENGTH && normalizeShortCode(code) === code
}
