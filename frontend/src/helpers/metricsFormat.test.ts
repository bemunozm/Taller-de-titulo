import { describe, expect, it } from 'vitest'
import {
  describeMetricsPeriod,
  formatCount,
  formatDayLong,
  formatDayShort,
  formatDayWithWeekday,
  formatDuration,
  formatHour,
  formatRate,
  formatStay,
  formatTarget,
  formatWeekdayShort,
  share,
} from './metricsFormat'

describe('formato de cifras', () => {
  it('usa coma decimal y punto de miles', () => {
    expect(formatRate(96.4)).toBe('96,4')
    expect(formatRate(100)).toBe('100,0')
    expect(formatCount(1284)).toBe('1.284')
    expect(formatTarget(95)).toBe('95')
    expect(formatTarget(97.5)).toBe('97,5')
  })

  it('duración de una pasada', () => {
    expect(formatDuration(1800)).toBe('1,8 s')
    expect(formatDuration(11200)).toBe('11,2 s')
    expect(formatDuration(40)).toBe('menos de 0,1 s')
    expect(formatDuration(65_000)).toBe('1 min 5 s')
    expect(formatDuration(120_000)).toBe('2 min')
    expect(formatDuration(null)).toBe('–')
  })

  it('estadía de una visita', () => {
    expect(formatStay(100)).toBe('1 h 40 min')
    expect(formatStay(40)).toBe('40 min')
    expect(formatStay(120)).toBe('2 h')
    expect(formatStay(0)).toBe('0 min')
  })

  it('porción de un total', () => {
    expect(share(1, 4)).toBe(25)
    expect(share(3, 0)).toBe(0)
  })
})

describe('fechas sin parsear con Date local', () => {
  it('no corre el día: 2026-12-04 es viernes 4 de diciembre', () => {
    expect(formatDayWithWeekday('2026-12-04')).toBe('vie 4 dic')
    expect(formatDayShort('2026-11-09')).toBe('9 nov')
    expect(formatDayLong('2026-12-04')).toBe('viernes 4 de diciembre')
  })

  it('el primer día del año y del mes', () => {
    expect(formatDayWithWeekday('2027-01-01')).toBe('vie 1 ene')
  })

  it('días de la semana del mapa de horas (1 lunes a 7 domingo) y horas', () => {
    expect(formatWeekdayShort(1)).toBe('Lun')
    expect(formatWeekdayShort(7)).toBe('Dom')
    expect(formatHour(8)).toBe('08:00')
  })

  it('subtítulo del período', () => {
    expect(describeMetricsPeriod('today', '2026-12-08', '2026-12-08')).toBe('Hoy')
    expect(describeMetricsPeriod('30d', '2026-11-09', '2026-12-08')).toBe('Últimos 30 días')
    expect(describeMetricsPeriod('custom', '2026-10-01', '2026-12-08')).toBe('Del 1 oct al 8 dic')
    expect(describeMetricsPeriod('custom', '2026-10-01', '2026-10-01')).toBe('1 oct')
  })
})
