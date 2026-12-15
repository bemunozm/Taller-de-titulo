// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HOUSE_NUMBER_MAX_LENGTH, HOUSE_NUMBER_PATTERN, isValidHouseNumber, normalizeHouseNumber, typedHouseNumber } from './visitorHouse'

// Espejo del DTO: backend/src/common/validation/house-number.ts (`IsHouseNumber`).
const backendPath = [
  resolve(process.cwd(), '..', 'backend', 'src', 'common', 'validation', 'house-number.ts'),
  resolve(process.cwd(), 'backend', 'src', 'common', 'validation', 'house-number.ts'),
].find((candidate) => existsSync(candidate))

describe('visitorHouse', () => {
  it.runIf(backendPath !== undefined)('usa el mismo largo y la misma forma que el DTO del backend', () => {
    const source = readFileSync(backendPath as string, 'utf8')
    expect(source).toContain(`HOUSE_NUMBER_MAX_LENGTH = ${HOUSE_NUMBER_MAX_LENGTH};`)
    expect(source).toContain(`HOUSE_NUMBER_PATTERN = ${HOUSE_NUMBER_PATTERN.toString()};`)
  })

  it.each(['1203', 'A-303', 'Casa 5', 'b-12'])('acepta "%s"', (value) => {
    expect(isValidHouseNumber(value)).toBe(true)
  })

  it.each(['', 'A--303', 'A-', '-A', 'A 303 ', 'A_303', 'Ñ1', 'x'.repeat(33)])('rechaza "%s"', (value) => {
    expect(isValidHouseNumber(value)).toBe(false)
  })

  it('al escribir solo deja letras, números, espacio y guion, sin separadores al inicio, hasta 32', () => {
    expect(typedHouseNumber(' -A·30#3')).toBe('A303')
    expect(typedHouseNumber('9'.repeat(40))).toHaveLength(HOUSE_NUMBER_MAX_LENGTH)
  })

  it('al enviar normaliza separadores repetidos o colgando', () => {
    expect(normalizeHouseNumber('A - 303 ')).toBe('A-303')
    expect(normalizeHouseNumber('Casa  5-')).toBe('Casa 5')
    expect(isValidHouseNumber(normalizeHouseNumber('A -- 303'))).toBe(true)
  })
})
