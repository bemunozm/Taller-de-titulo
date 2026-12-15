import { describe, expect, it } from 'vitest'
import { describePending } from './traceFilterOptions'
import { describeShown, formatClockSeconds, formatMoment, traceDayHeading } from './traceFormat'

describe('traceDayHeading', () => {
  it('Hoy y Ayer llevan la fecha, en mayúsculas', () => {
    expect(traceDayHeading('2026-12-05', 'Hoy')).toBe('HOY · SÁBADO 5 DE DICIEMBRE')
    expect(traceDayHeading('2026-12-04', 'Ayer')).toBe('AYER · VIERNES 4 DE DICIEMBRE')
  })

  it('otros días muestran solo la fecha', () => {
    expect(traceDayHeading('2026-11-30', 'Lunes 30 de noviembre')).toBe('LUNES 30 DE NOVIEMBRE')
  })
})

describe('formato de momentos', () => {
  it('hora con segundos y fecha larga, en hora local', () => {
    const value = new Date(2026, 11, 5, 18, 4, 12).toISOString()

    expect(formatClockSeconds(value)).toBe('18:04:12')
    expect(formatMoment(value)).toBe('Sábado 5 de diciembre, 18:04:12')
    expect(formatMoment(value, false)).toBe('Sábado 5 de diciembre, 18:04')
  })

  it('una fecha inválida no se inventa', () => {
    expect(formatClockSeconds('x')).toBe('')
    expect(formatMoment('x')).toBeNull()
  })
})

describe('textos de la lista', () => {
  it('"Mostrando 9 de 128" y "1 registro nuevo"', () => {
    expect(describeShown(9, 128)).toBe('Mostrando 9 de 128')
    expect(describePending(1)).toBe('1 registro nuevo')
    expect(describePending(3)).toBe('3 registros nuevos')
  })
})
