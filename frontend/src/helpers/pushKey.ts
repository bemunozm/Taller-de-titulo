/** Largo en bytes de una clave pública P-256 sin comprimir (VAPID): 0x04 + X (32) + Y (32). */
const VAPID_KEY_BYTES = 65

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * Convierte la clave pública del servidor (base64url, 87 caracteres) en los bytes que pide
 * `pushManager.subscribe({ applicationServerKey })`. Lanza si no es una clave P-256 sin
 * comprimir: mejor fallar aquí con un mensaje claro que dentro del navegador.
 *
 * Decodifica a mano (sin `atob` ni expresiones regulares) para validar cada carácter y
 * funcionar igual en cualquier entorno.
 */
export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const trimmed = value.trim()
  let end = trimmed.length
  while (end > 0 && trimmed.charAt(end - 1) === '=') end -= 1
  const input = trimmed.slice(0, end)
  if (input.length === 0) throw new Error('La clave pública de avisos está vacía.')

  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const char of input) {
    let index = BASE64URL_ALPHABET.indexOf(char)
    if (index < 0) index = BASE64_ALPHABET.indexOf(char)
    if (index < 0) throw new Error('La clave pública de avisos tiene caracteres no válidos.')
    buffer = (buffer << 6) | index
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
      buffer &= (1 << bits) - 1
    }
  }

  if (bytes.length !== VAPID_KEY_BYTES || bytes[0] !== 0x04) {
    throw new Error('La clave pública de avisos no tiene el formato esperado.')
  }

  const result = new Uint8Array(new ArrayBuffer(bytes.length))
  result.set(bytes)
  return result
}

/** Compara la clave con la que nació una suscripción (`options.applicationServerKey`) con la actual. */
export function sameApplicationServerKey(existing: ArrayBuffer | null | undefined, expected: Uint8Array): boolean {
  if (!existing) return false
  const bytes = new Uint8Array(existing)
  if (bytes.length !== expected.length) return false
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== expected[index]) return false
  }
  return true
}
