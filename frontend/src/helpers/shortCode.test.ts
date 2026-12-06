import { describe, expect, it } from 'vitest'
import {
  formatShortCode,
  normalizeShortCode,
  SHORT_CODE_ALPHABET,
} from './shortCode'

describe('SHORT_CODE_ALPHABET', () => {
  it('tiene 31 símbolos, sin 0, 1, O, I ni L', () => {
    expect(SHORT_CODE_ALPHABET).toHaveLength(31)
    expect(new Set(SHORT_CODE_ALPHABET).size).toBe(31)
    for (const forbidden of '01OIL') {
      expect(SHORT_CODE_ALPHABET).not.toContain(forbidden)
    }
  })

  it('es el alfabeto del backend, tal cual', () => {
    expect(SHORT_CODE_ALPHABET).toBe('23456789ABCDEFGHJKMNPQRSTUVWXYZ')
  })
})

describe('normalizeShortCode', () => {
  it.each([
    ['K7MQ2RX9', 'K7MQ2RX9'],
    ['K7MQ-2RX9', 'K7MQ2RX9'],
    ['k7mq-2rx9', 'K7MQ2RX9'],
    ['  k7mq 2rx9 ', 'K7MQ2RX9'],
    ['K7MQ–2RX9', 'K7MQ2RX9'],
  ])('%j queda como %j', (input, expected) => {
    expect(normalizeShortCode(input)).toBe(expected)
  })

  it('descarta los caracteres fuera del alfabeto (los que se confunden y los símbolos)', () => {
    expect(normalizeShortCode('K0O1IL7!?*MQ')).toBe('K7MQ')
  })

  it('no recorta el largo: eso lo decide quien escribe', () => {
    expect(normalizeShortCode('K7MQ2RX9K7MQ')).toBe('K7MQ2RX9K7MQ')
  })

  it('un texto sin ningún carácter válido queda vacío', () => {
    expect(normalizeShortCode('0101 -- OIL')).toBe('')
  })
})

describe('formatShortCode', () => {
  it('agrupa de a cuatro con un guion', () => {
    expect(formatShortCode('K7MQ2RX9')).toBe('K7MQ-2RX9')
    expect(formatShortCode('k7mq-2rx9')).toBe('K7MQ-2RX9')
  })

  it('un código incompleto lleva guion solo si pasa del primer grupo', () => {
    expect(formatShortCode('K7M')).toBe('K7M')
    expect(formatShortCode('K7MQ')).toBe('K7MQ')
    expect(formatShortCode('K7MQ2')).toBe('K7MQ-2')
  })

  it('no pasa de 8 caracteres', () => {
    expect(formatShortCode('K7MQ2RX9ZZZZ')).toBe('K7MQ-2RX9')
  })

  it('vacío sigue vacío', () => {
    expect(formatShortCode('')).toBe('')
  })
})
