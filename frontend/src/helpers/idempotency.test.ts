import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './httpErrors'
import {
  IDEMPOTENCY_EXPIRED_MESSAGE,
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_RECORD_DELETED_MESSAGE,
  idempotencyConfig,
  isIdempotencyConflict,
  newIdempotencyKey,
} from './idempotency'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('newIdempotencyKey', () => {
  it('es un UUID v4 y cada llamada da uno distinto', () => {
    const first = newIdempotencyKey()
    const second = newIdempotencyKey()

    expect(first).toMatch(UUID_V4)
    expect(second).not.toBe(first)
  })

  it('sin crypto.randomUUID (contexto no seguro) arma un UUID v4 válido con getRandomValues', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(0xff)
        return bytes
      },
    })

    const key = newIdempotencyKey()

    expect(key).toMatch(UUID_V4)
    expect(key).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
  })
})

describe('idempotencyConfig', () => {
  it('con clave devuelve la cabecera Idempotency-Key', () => {
    expect(idempotencyConfig('abc')).toEqual({ headers: { [IDEMPOTENCY_HEADER]: 'abc' } })
    expect(IDEMPOTENCY_HEADER).toBe('Idempotency-Key')
  })

  it('sin clave no agrega nada', () => {
    expect(idempotencyConfig()).toBeUndefined()
    expect(idempotencyConfig('')).toBeUndefined()
  })
})

describe('isIdempotencyConflict', () => {
  it('reconoce los dos 409 de idempotencia por su mensaje', () => {
    expect(isIdempotencyConflict(new ApiError(IDEMPOTENCY_RECORD_DELETED_MESSAGE, 409))).toBe(true)
    expect(isIdempotencyConflict(new ApiError(IDEMPOTENCY_EXPIRED_MESSAGE, 409))).toBe(true)
  })

  it('la patente duplicada y otros 409 no lo son', () => {
    expect(isIdempotencyConflict(new ApiError('Ya existe un vehículo con patente ABCD12 en este condominio', 409))).toBe(false)
    expect(isIdempotencyConflict(new ApiError('Ya existe un vehículo con esa patente en el condominio', 409))).toBe(false)
  })

  it('el mismo mensaje con otro estado, o un error que no es de la API, no lo es', () => {
    expect(isIdempotencyConflict(new ApiError(IDEMPOTENCY_EXPIRED_MESSAGE, 400))).toBe(false)
    expect(isIdempotencyConflict(new Error(IDEMPOTENCY_EXPIRED_MESSAGE))).toBe(false)
    expect(isIdempotencyConflict(undefined)).toBe(false)
  })
})
