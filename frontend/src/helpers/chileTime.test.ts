import { describe, expect, it } from 'vitest'
import {
  addDaysToKey,
  chileDayKey,
  daysBetweenKeys,
  endOfChileDay,
  formatChileClock,
  formatChileDateTime,
  isDayKey,
  startOfChileDay,
} from './chileTime'

describe('hora de Chile', () => {
  it('el día de Chile no es el día UTC cruzada la medianoche UTC (verano, UTC-3)', () => {
    // 23:30 del 7 de diciembre en Chile = 02:30 UTC del 8.
    const now = new Date('2026-12-08T02:30:00Z')
    expect(chileDayKey(now)).toBe('2026-12-07')
    expect(startOfChileDay('2026-12-07').toISOString()).toBe('2026-12-07T03:00:00.000Z')
  })

  it('invierno (UTC-4): la medianoche de Chile es a las 04:00 UTC', () => {
    const now = new Date('2026-07-08T03:30:00Z')
    expect(chileDayKey(now)).toBe('2026-07-07')
    expect(startOfChileDay('2026-07-07').toISOString()).toBe('2026-07-07T04:00:00.000Z')
  })

  it('el día termina un milisegundo antes de la medianoche siguiente', () => {
    expect(endOfChileDay('2026-12-07').toISOString()).toBe('2026-12-08T02:59:59.999Z')
  })

  it('cambio de hora de septiembre: la medianoche no existe y el día empieza a la 01:00', () => {
    expect(startOfChileDay('2026-09-06').toISOString()).toBe('2026-09-06T04:00:00.000Z')
    expect(endOfChileDay('2026-09-05').toISOString()).toBe('2026-09-06T03:59:59.999Z')
  })

  it('cambio de hora de abril: el día del retroceso dura 25 horas', () => {
    const start = startOfChileDay('2026-04-04')
    const end = endOfChileDay('2026-04-04')
    expect(Math.round((end.getTime() - start.getTime()) / 3_600_000)).toBe(25)
  })

  it('formatea hora y fecha en horario de Chile, no del navegador', () => {
    expect(formatChileClock('2026-12-08T18:32:10Z')).toBe('15:32')
    expect(formatChileDateTime('2026-12-08T02:30:05Z')).toBe('2026-12-07 23:30:05')
    expect(formatChileClock('no es fecha')).toBe('')
  })

  it('claves de día: suma, diferencia y validación sin pasar por la zona local', () => {
    expect(addDaysToKey('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysToKey('2026-03-01', -1)).toBe('2026-02-28')
    expect(daysBetweenKeys('2026-12-01', '2026-12-08')).toBe(7)
    expect(isDayKey('2026-02-30')).toBe(false)
    expect(isDayKey('2026-12-1')).toBe(false)
    expect(isDayKey('2026-12-08')).toBe(true)
  })
})
