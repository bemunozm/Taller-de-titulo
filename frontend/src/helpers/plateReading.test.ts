import { describe, expect, it } from 'vitest'
import { getPlateReading } from './plateReading'

describe('getPlateReading', () => {
  it('une cada letra con su confianza y marca las dudosas (< 0.6)', () => {
    const reading = getPlateReading('BBCL21', {
      char_confidences: [0.99, 0.97, 0.95, 0.42, 0.98, 0.99],
      track: { reads: 8, votes: 5 },
    })

    expect(reading?.letters.map((letter) => letter.char).join('')).toBe('BBCL21')
    expect(reading?.letters.map((letter) => letter.doubtful)).toEqual([false, false, false, true, false, false])
    expect(reading?.doubtfulCount).toBe(1)
    expect(reading?.agreement).toBe('Coincidió en 5 de 8 lecturas.')
    expect(reading?.verdict).toBe('La letra marcada se leyó con dudas.')
  })

  it('con todas las letras seguras lo dice', () => {
    const reading = getPlateReading('KJTR42', { char_confidences: [0.9, 0.9, 0.9, 0.9, 0.9, 0.9] })

    expect(reading?.doubtfulCount).toBe(0)
    expect(reading?.verdict).toBe('Todas las letras se leyeron bien.')
    expect(reading?.agreement).toBeNull()
  })

  it('varias dudosas: "Las letras marcadas..."', () => {
    const reading = getPlateReading('JKMN04', { char_confidences: [0.9, 0.3, 0.2, 0.9, 0.9, 0.9] })

    expect(reading?.doubtfulCount).toBe(2)
    expect(reading?.verdict).toBe('Las letras marcadas se leyeron con dudas.')
  })

  it('una confianza justo en 0.6 no es dudosa', () => {
    expect(getPlateReading('KJTR42', { char_confidences: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6] })?.doubtfulCount).toBe(0)
  })

  it('si el largo no coincide (patente corregida) muestra las letras sin marcar ninguna', () => {
    const reading = getPlateReading('KJTR42', { char_confidences: [0.1, 0.1, 0.1], track: { reads: 4, votes: 4 } })

    expect(reading?.letters.every((letter) => letter.confidence === null && !letter.doubtful)).toBe(true)
    expect(reading?.verdict).toBeNull()
    expect(reading?.agreement).toBe('Coincidió en 4 de 4 lecturas.')
  })

  it('sin datos de lectura se omite (null)', () => {
    expect(getPlateReading('KJTR42', null)).toBeNull()
    expect(getPlateReading('KJTR42', {})).toBeNull()
    expect(getPlateReading('KJTR42', { char_confidences: 'x' })).toBeNull()
    expect(getPlateReading('KJTR42', { char_confidences: [0.9, 'a'] })).toBeNull()
    expect(getPlateReading('', { char_confidences: [] })).toBeNull()
  })

  it('un seguimiento sin números válidos no inventa coincidencias', () => {
    expect(getPlateReading('KJTR42', { track: { reads: 0, votes: 0 } })).toBeNull()
    expect(getPlateReading('KJTR42', { track: { reads: 'ocho' } })).toBeNull()
  })
})
