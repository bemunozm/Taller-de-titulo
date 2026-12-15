import { describe, expect, it } from 'vitest'
import { sameApplicationServerKey, urlBase64ToUint8Array } from './pushKey'

/** Una clave P-256 sin comprimir de prueba: 0x04 y 64 bytes, codificada en base64url como la entrega el servidor. */
function makeKey(): { bytes: Uint8Array; base64url: string } {
  const bytes = new Uint8Array(65)
  bytes[0] = 0x04
  for (let index = 1; index < bytes.length; index += 1) bytes[index] = (index * 7 + 3) % 256
  const base64url = Buffer.from(bytes).toString('base64url')
  return { bytes, base64url }
}

describe('urlBase64ToUint8Array', () => {
  it('convierte la clave del servidor (87 caracteres base64url) en sus 65 bytes', () => {
    const { bytes, base64url } = makeKey()

    expect(base64url).toHaveLength(87)
    expect(Array.from(urlBase64ToUint8Array(base64url))).toEqual(Array.from(bytes))
  })

  it('acepta el relleno "=" y los espacios alrededor', () => {
    const { bytes, base64url } = makeKey()

    expect(Array.from(urlBase64ToUint8Array(`  ${base64url}==  `))).toEqual(Array.from(bytes))
  })

  it('acepta también base64 clásico (+ y /), por si un servidor lo entrega así', () => {
    const { bytes } = makeKey()
    const classic = Buffer.from(bytes).toString('base64')

    expect(Array.from(urlBase64ToUint8Array(classic))).toEqual(Array.from(bytes))
  })

  it('devuelve un arreglo respaldado por un ArrayBuffer (lo que exige applicationServerKey)', () => {
    expect(urlBase64ToUint8Array(makeKey().base64url).buffer).toBeInstanceOf(ArrayBuffer)
  })

  it.each([
    ['vacía', ''],
    ['solo espacios', '   '],
    ['caracteres no válidos', 'AB$%'.repeat(22)],
    ['demasiado corta', 'BAEC'],
    ['demasiado larga', makeKey().base64url + 'AAAA'],
  ])('rechaza una clave %s', (_name, value) => {
    expect(() => urlBase64ToUint8Array(value)).toThrow()
  })

  it('rechaza una clave de 65 bytes que no empieza con 0x04 (no es un punto sin comprimir)', () => {
    const { bytes } = makeKey()
    bytes[0] = 0x02

    expect(() => urlBase64ToUint8Array(Buffer.from(bytes).toString('base64url'))).toThrow(/formato/)
  })

  it('no se cuelga con una entrada enorme de "=" (sin expresiones regulares costosas)', () => {
    const started = Date.now()

    expect(() => urlBase64ToUint8Array('='.repeat(200_000))).toThrow()
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('sameApplicationServerKey', () => {
  it('compara byte a byte la clave de una suscripción con la actual', () => {
    const { bytes } = makeKey()
    const same = new Uint8Array(bytes).buffer
    const different = new Uint8Array(bytes)
    different[10] = (different[10] + 1) % 256

    expect(sameApplicationServerKey(same, bytes)).toBe(true)
    expect(sameApplicationServerKey(different.buffer, bytes)).toBe(false)
    expect(sameApplicationServerKey(new Uint8Array([4, 1]).buffer, bytes)).toBe(false)
    expect(sameApplicationServerKey(null, bytes)).toBe(false)
    expect(sameApplicationServerKey(undefined, bytes)).toBe(false)
  })
})
