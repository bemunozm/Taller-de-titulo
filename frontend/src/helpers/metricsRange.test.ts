import { describe, expect, it } from 'vitest'
import {
  customRangeError,
  metricsRangeChanges,
  readMetricsRange,
  resolveMetricsRange,
  METRICS_RANGE_ERRORS,
} from './metricsRange'

// 23:30 del 7 de diciembre en Chile (ya es 8 de diciembre en UTC).
const NOW = new Date('2026-12-08T02:30:00Z')

describe('resolveMetricsRange', () => {
  it('"Hoy" arranca en la medianoche de Chile y llega hasta ahora', () => {
    const range = resolveMetricsRange({ preset: 'today', from: '', to: '' }, NOW)
    expect(range).toMatchObject({
      ok: true,
      from: '2026-12-07T03:00:00.000Z',
      to: '2026-12-08T02:30:00.000Z',
      fromKey: '2026-12-07',
      toKey: '2026-12-07',
      days: 1,
      includesToday: true,
    })
  })

  it('"7 días" y "30 días" cuentan el día de hoy de Chile como el último', () => {
    const week = resolveMetricsRange({ preset: '7d', from: '', to: '' }, NOW)
    expect(week).toMatchObject({ ok: true, fromKey: '2026-12-01', toKey: '2026-12-07', days: 7 })
    const month = resolveMetricsRange({ preset: '30d', from: '', to: '' }, NOW)
    expect(month).toMatchObject({ ok: true, fromKey: '2026-11-08', toKey: '2026-12-07', days: 30 })
    if (month.ok) expect(month.from).toBe('2026-11-08T03:00:00.000Z')
  })

  it('un período elegido a mano abarca días completos de Chile', () => {
    const range = resolveMetricsRange({ preset: 'custom', from: '2026-10-01', to: '2026-10-31' }, NOW)
    expect(range).toMatchObject({
      ok: true,
      from: '2026-10-01T03:00:00.000Z',
      to: '2026-11-01T02:59:59.999Z',
      days: 31,
      includesToday: false,
    })
  })

  it('si el período elegido termina hoy, llega hasta ahora y sigue refrescándose', () => {
    const range = resolveMetricsRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-07' }, NOW)
    expect(range).toMatchObject({ ok: true, to: '2026-12-08T02:30:00.000Z', includesToday: true })
  })

  it('rechaza fechas sin elegir, invertidas, futuras y de más de 90 días', () => {
    const resolve = (from: string, to: string) => resolveMetricsRange({ preset: 'custom', from, to }, NOW)
    expect(resolve('', '2026-12-01')).toEqual({ ok: false, error: METRICS_RANGE_ERRORS.missing })
    expect(resolve('2026-12-05', '2026-12-01')).toEqual({ ok: false, error: METRICS_RANGE_ERRORS.inverted })
    expect(resolve('2026-12-01', '2026-12-09')).toEqual({ ok: false, error: METRICS_RANGE_ERRORS.future })
    expect(resolve('2026-09-01', '2026-12-07')).toEqual({ ok: false, error: 'Máximo 90 días.' })
  })

  it('90 días justos sí se aceptan; 91 no', () => {
    expect(resolveMetricsRange({ preset: 'custom', from: '2026-09-09', to: '2026-12-07' }, NOW).ok).toBe(true)
    expect(resolveMetricsRange({ preset: 'custom', from: '2026-09-08', to: '2026-12-07' }, NOW).ok).toBe(false)
  })

  it('un período de 90 días que cruza el retroceso de hora de abril no supera los 90 días reales', () => {
    const now = new Date('2026-06-01T15:00:00Z')
    const range = resolveMetricsRange({ preset: 'custom', from: '2026-03-02', to: '2026-05-30' }, now)
    expect(range.ok).toBe(false)
  })
})

describe('período en la URL', () => {
  it('sin parámetros usa 30 días y la URL queda corta', () => {
    const input = readMetricsRange(new URLSearchParams(''))
    expect(input).toEqual({ preset: '30d', from: '', to: '' })
    expect(metricsRangeChanges(input)).toEqual({ range: null, from: null, to: null })
  })

  it('lee y escribe el período "Otro" con sus fechas', () => {
    const input = readMetricsRange(new URLSearchParams('range=custom&from=2026-10-01&to=2026-10-31'))
    expect(input).toEqual({ preset: 'custom', from: '2026-10-01', to: '2026-10-31' })
    expect(metricsRangeChanges(input)).toEqual({ range: 'custom', from: '2026-10-01', to: '2026-10-31' })
  })

  it('ignora un período y fechas inválidos', () => {
    expect(readMetricsRange(new URLSearchParams('range=ayer')).preset).toBe('30d')
    expect(readMetricsRange(new URLSearchParams('range=custom&from=2026-13-01&to=x'))).toEqual({
      preset: 'custom',
      from: '',
      to: '',
    })
    expect(metricsRangeChanges({ preset: '7d', from: '2026-10-01', to: '' })).toEqual({ range: '7d', from: null, to: null })
  })

  it('customRangeError no avisa mientras falte una fecha', () => {
    expect(customRangeError('2026-10-01', '', NOW)).toBeNull()
    expect(customRangeError('2026-10-05', '2026-10-01', NOW)).toBe(METRICS_RANGE_ERRORS.inverted)
  })
})
