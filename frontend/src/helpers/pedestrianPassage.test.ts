import { describe, expect, it } from 'vitest'
import { dateInputToIso, describePassageLine, pedestrianDirectionMeta } from './pedestrianPassage'

describe('dateInputToIso', () => {
  it('convierte YYYY-MM-DD local al inicio o al final del día', () => {
    expect(new Date(dateInputToIso('2026-12-04', 'start') ?? '').getTime()).toBe(new Date(2026, 11, 4, 0, 0, 0, 0).getTime())
    expect(new Date(dateInputToIso('2026-12-04', 'end') ?? '').getTime()).toBe(new Date(2026, 11, 4, 23, 59, 59, 999).getTime())
  })

  it('devuelve undefined si está vacío, mal formado o es una fecha que no existe', () => {
    expect(dateInputToIso('', 'start')).toBeUndefined()
    expect(dateInputToIso('04-12-2026', 'start')).toBeUndefined()
    expect(dateInputToIso('2026-02-31', 'end')).toBeUndefined()
  })
})

describe('textos', () => {
  it('la dirección tiene etiqueta en texto (no solo color)', () => {
    expect(pedestrianDirectionMeta('entry').label).toBe('Entró')
    expect(pedestrianDirectionMeta('exit').label).toBe('Salió')
  })

  it('describePassageLine explica que la flecha apunta hacia afuera', () => {
    expect(describePassageLine(null)).toMatch(/no se registran/)
    expect(describePassageLine({ from: { x: 0.3, y: 0.6 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' })).toMatch(/hacia afuera/)
  })
})
