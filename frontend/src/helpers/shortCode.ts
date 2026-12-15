/**
 * Código corto de un pase de visita: 8 caracteres que se pueden dictar o
 * escribir cuando el QR no se puede leer. Sin 0, 1, O, I ni L, para que no se
 * confundan al leerlos en voz alta. Mismo alfabeto que el backend.
 */
export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const SHORT_CODE_LENGTH = 8
/** Caracteres por grupo al mostrarlo: `K7MQ-2RX9`. */
export const SHORT_CODE_GROUP_LENGTH = 4

const ALPHABET_SET: ReadonlySet<string> = new Set(SHORT_CODE_ALPHABET)

/**
 * Deja solo mayúsculas del alfabeto: quita el guion, los espacios y cualquier
 * carácter que no pueda ser parte de un código. No recorta el largo.
 */
export function normalizeShortCode(input: string): string {
  let result = ''
  for (const char of input.toUpperCase()) {
    if (ALPHABET_SET.has(char)) result += char
  }
  return result
}

/** `K7MQ2RX9` (o `k7mq-2rx9`) como `K7MQ-2RX9`; un código incompleto lleva guion solo si pasa del primer grupo. */
export function formatShortCode(input: string): string {
  const code = normalizeShortCode(input).slice(0, SHORT_CODE_LENGTH)
  if (code.length <= SHORT_CODE_GROUP_LENGTH) return code
  return `${code.slice(0, SHORT_CODE_GROUP_LENGTH)}-${code.slice(SHORT_CODE_GROUP_LENGTH)}`
}
