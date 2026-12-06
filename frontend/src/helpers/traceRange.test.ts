import { describe, expect, it } from 'vitest'
import { describeRange, MAX_RANGE_DAYS, resolveRange } from './traceRange'

// Sábado 5 de diciembre de 2026, 18:30 en la hora local del navegador.
const NOW = new Date(2026, 11, 5, 18, 30, 0)

const local = (iso: string) => new Date(iso)

describe('resolveRange: rangos en hora LOCAL', () => {
  it('Hoy va de las 00:00 a las 23:59:59.999 locales', () => {
    const result = resolveRange({ preset: 'today', from: '', to: '' }, NOW)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(local(result.from).getTime()).toBe(new Date(2026, 11, 5, 0, 0, 0, 0).getTime())
    expect(local(result.to).getTime()).toBe(new Date(2026, 11, 5, 23, 59, 59, 999).getTime())
    expect(result.days).toBe(1)
  })

  it('Hoy y ayer empieza ayer a las 00:00 local', () => {
    const result = resolveRange({ preset: '2days', from: '', to: '' }, NOW)

    if (!result.ok) throw new Error('rango inválido')
    expect(local(result.from).getTime()).toBe(new Date(2026, 11, 4, 0, 0, 0, 0).getTime())
    expect(result.days).toBe(2)
  })

  it('Últimos 7 y 30 días incluyen hoy', () => {
    const seven = resolveRange({ preset: '7days', from: '', to: '' }, NOW)
    const thirty = resolveRange({ preset: '30days', from: '', to: '' }, NOW)

    if (!seven.ok || !thirty.ok) throw new Error('rango inválido')
    expect(local(seven.from).getTime()).toBe(new Date(2026, 11, -1, 0, 0, 0, 0).getTime())
    expect(local(thirty.from).getTime()).toBe(new Date(2026, 10, 6, 0, 0, 0, 0).getTime())
    expect(thirty.days).toBe(30)
  })

  it('cruza el cambio de mes sin correr un día', () => {
    const result = resolveRange({ preset: '2days', from: '', to: '' }, new Date(2026, 0, 1, 9, 0, 0))

    if (!result.ok) throw new Error('rango inválido')
    expect(local(result.from).getTime()).toBe(new Date(2025, 11, 31, 0, 0, 0, 0).getTime())
  })

  it('fechas elegidas: "YYYY-MM-DD" es el día local, no UTC', () => {
    const result = resolveRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-03' }, NOW)

    if (!result.ok) throw new Error('rango inválido')
    expect(local(result.from).getTime()).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).getTime())
    expect(local(result.to).getTime()).toBe(new Date(2026, 11, 3, 23, 59, 59, 999).getTime())
    expect(result.days).toBe(3)
  })

  it('con una sola fecha usa el mismo día en los dos extremos', () => {
    const result = resolveRange({ preset: 'custom', from: '2026-12-01', to: '' }, NOW)

    if (!result.ok) throw new Error('rango inválido')
    expect(result.days).toBe(1)
  })

  it('un rango invertido se rechaza con el motivo', () => {
    expect(resolveRange({ preset: 'custom', from: '2026-12-05', to: '2026-12-01' }, NOW)).toEqual({
      ok: false,
      error: 'La fecha "Desde" es posterior a "Hasta".',
    })
  })

  it(`el máximo es de ${MAX_RANGE_DAYS} días: 90 sirve, 91 no`, () => {
    expect(resolveRange({ preset: 'custom', from: '2026-09-07', to: '2026-12-05' }, NOW).ok).toBe(true)
    expect(resolveRange({ preset: 'custom', from: '2026-09-06', to: '2026-12-05' }, NOW)).toEqual({
      ok: false,
      error: 'El rango máximo es de 90 días.',
    })
  })

  it('sin fechas válidas pide elegirlas', () => {
    expect(resolveRange({ preset: 'custom', from: '', to: '' }, NOW)).toEqual({ ok: false, error: 'Elige las fechas del rango.' })
    expect(resolveRange({ preset: 'custom', from: '2026-02-31', to: '2026-02-31' }, NOW).ok).toBe(false)
  })
})

describe('describeRange', () => {
  it('los rangos fijos usan su nombre', () => {
    expect(describeRange({ preset: '2days', from: '', to: '' })).toBe('Hoy y ayer')
    expect(describeRange({ preset: 'custom', from: '', to: '' })).toBe('Elegir fechas')
  })

  it('con fechas elegidas las muestra', () => {
    expect(describeRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' })).toBe('1/12 – 5/12')
    expect(describeRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-01' })).toBe('1/12')
  })
})
