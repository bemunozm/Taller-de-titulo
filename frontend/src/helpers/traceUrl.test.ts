import { describe, expect, it } from 'vitest'
import { filterChanges, hasActiveFilters, parseTab, readFilters, readInitialQuery } from './traceUrl'

describe('readInitialQuery', () => {
  it('lee ?q= recortado y sin pasar de 100 caracteres', () => {
    expect(readInitialQuery(new URLSearchParams('tab=vehicles&q=%20KJTR42%20'))).toBe('KJTR42')
    expect(readInitialQuery(new URLSearchParams(`q=${'a'.repeat(150)}`))).toHaveLength(100)
  })

  it('sin ?q= es vacía', () => {
    expect(readInitialQuery(new URLSearchParams('tab=vehicles'))).toBe('')
  })
})

describe('parseTab', () => {
  it('acepta las pestañas nuevas', () => {
    expect(parseTab('vehicles')).toBe('vehicles')
    expect(parseTab('alerts')).toBe('alerts')
    expect(parseTab('people')).toBe('people')
  })

  it('acepta los valores antiguos de ?tab=', () => {
    expect(parseTab('access')).toBe('vehicles')
    expect(parseTab('anomalies')).toBe('alerts')
  })

  it('un valor desconocido o vacío no es pestaña', () => {
    expect(parseTab('otra')).toBeNull()
    expect(parseTab('')).toBeNull()
    expect(parseTab(null)).toBeNull()
  })
})

describe('readFilters', () => {
  it('sin parámetros: "Hoy y ayer", todas las cámaras y todos los resultados', () => {
    expect(readFilters(new URLSearchParams(), 'vehicles')).toEqual({
      range: { preset: '2days', from: '', to: '' },
      camera: '',
      result: '',
    })
  })

  it('lee rango, cámara y resultado', () => {
    const filters = readFilters(new URLSearchParams('range=7days&camera=cam-1&result=Denegado'), 'vehicles')

    expect(filters.range.preset).toBe('7days')
    expect(filters.camera).toBe('cam-1')
    expect(filters.result).toBe('Denegado')
  })

  it('las fechas elegidas solo cuentan con range=custom y formato YYYY-MM-DD', () => {
    expect(readFilters(new URLSearchParams('range=custom&from=2026-12-01&to=2026-12-03'), 'vehicles').range).toEqual({
      preset: 'custom',
      from: '2026-12-01',
      to: '2026-12-03',
    })
    expect(readFilters(new URLSearchParams('from=2026-12-01'), 'vehicles').range.from).toBe('')
    expect(readFilters(new URLSearchParams('range=custom&from=ayer'), 'vehicles').range.from).toBe('')
  })

  it('un rango desconocido vuelve al inicial', () => {
    expect(readFilters(new URLSearchParams('range=siempre'), 'vehicles').range.preset).toBe('2days')
  })

  it('el resultado se valida según la pestaña', () => {
    expect(readFilters(new URLSearchParams('result=Denegado'), 'alerts').result).toBe('')
    expect(readFilters(new URLSearchParams('result=open'), 'alerts').result).toBe('open')
    expect(readFilters(new URLSearchParams('result=entry'), 'people').result).toBe('entry')
    expect(readFilters(new URLSearchParams('result=entry'), 'vehicles').result).toBe('')
  })
})

describe('filterChanges y hasActiveFilters', () => {
  it('los valores iniciales se quitan de la URL', () => {
    expect(filterChanges({ range: { preset: '2days', from: '', to: '' }, camera: '', result: '' })).toEqual({
      range: null,
      from: null,
      to: null,
      camera: null,
      result: null,
    })
  })

  it('un rango personalizado escribe sus fechas', () => {
    expect(filterChanges({ range: { preset: 'custom', from: '2026-12-01', to: '2026-12-03' }, camera: 'c', result: 'open' })).toEqual({
      range: 'custom',
      from: '2026-12-01',
      to: '2026-12-03',
      camera: 'c',
      result: 'open',
    })
  })

  it('el rango inicial no cuenta como filtro activo; cualquier otro sí', () => {
    const initial = { range: { preset: '2days' as const, from: '', to: '' }, camera: '', result: '' }

    expect(hasActiveFilters(initial)).toBe(false)
    expect(hasActiveFilters({ ...initial, camera: 'cam-1' })).toBe(true)
    expect(hasActiveFilters({ ...initial, result: 'Denegado' })).toBe(true)
    expect(hasActiveFilters({ ...initial, range: { preset: 'today', from: '', to: '' } })).toBe(true)
  })
})
