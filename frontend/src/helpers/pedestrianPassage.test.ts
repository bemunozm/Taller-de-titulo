import { describe, expect, it } from 'vitest'
import {
  dateInputToIso,
  describePassageLine,
  formatCrossedAt,
  isInvertedDateRange,
  localDayRange,
  pedestrianDirectionMeta,
  pedestrianPassageDetailPath,
} from './pedestrianPassage'

describe('localDayRange', () => {
  it('va del primer al último milisegundo del día local del navegador', () => {
    const now = new Date(2026, 11, 4, 15, 30, 10)

    const { from, to } = localDayRange(now)

    expect(new Date(from).getTime()).toBe(new Date(2026, 11, 4, 0, 0, 0, 0).getTime())
    expect(new Date(to).getTime()).toBe(new Date(2026, 11, 4, 23, 59, 59, 999).getTime())
    // Son ISO 8601 en UTC (terminan en Z) listos para el query string.
    expect(from).toMatch(/Z$/)
    expect(to).toMatch(/Z$/)
  })

  it('un día de cambio de hora sigue acotado al día local (no suma 24 h fijas)', () => {
    const { from, to } = localDayRange(new Date(2026, 3, 5, 12, 0, 0))

    expect(new Date(from).getDate()).toBe(5)
    expect(new Date(to).getDate()).toBe(5)
  })
})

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

describe('isInvertedDateRange', () => {
  it('detecta un "Desde" posterior a "Hasta" y acepta el mismo día', () => {
    expect(isInvertedDateRange('2026-12-05', '2026-12-04')).toBe(true)
    expect(isInvertedDateRange('2026-12-04', '2026-12-04')).toBe(false)
    expect(isInvertedDateRange('2026-12-04', '')).toBe(false)
    expect(isInvertedDateRange('', '')).toBe(false)
  })
})

describe('textos y rutas', () => {
  it('la dirección tiene etiqueta en texto (no solo color)', () => {
    expect(pedestrianDirectionMeta('entry').label).toBe('Entró')
    expect(pedestrianDirectionMeta('exit').label).toBe('Salió')
  })

  it('el detalle escapa el id', () => {
    expect(pedestrianPassageDetailPath('a/b')).toBe('/traceability/people/a%2Fb')
  })

  it('formatCrossedAt rechaza fechas inválidas', () => {
    expect(formatCrossedAt('')).toBeNull()
    expect(formatCrossedAt('no es fecha')).toBeNull()
    expect(formatCrossedAt('2026-12-04T23:40:00.000Z')).toEqual(expect.any(String))
  })

  it('describePassageLine explica que la flecha apunta hacia afuera', () => {
    expect(describePassageLine(null)).toMatch(/no se registran/)
    expect(describePassageLine({ from: { x: 0.3, y: 0.6 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' })).toMatch(/hacia afuera/)
  })
})
