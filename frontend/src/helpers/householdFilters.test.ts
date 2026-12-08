import { describe, expect, it } from 'vitest'
import { familyStatusChanges, hasActiveFamilyFilters, readFamilySearch, readFamilyStatus, toFamilyListParams } from './familyFilters'
import { describePeriod, formatDayMonth, formatLongDate, formatShortDate } from './householdDates'
import { hasActiveUnitFilters, readUnitSearch, readUnitStatus, toUnitListParams, unitStatusChanges } from './unitFilters'

describe('filtros de unidades en la URL', () => {
  it('lee el estado y vuelve a "todas" si el valor es desconocido', () => {
    expect(readUnitStatus(new URLSearchParams('status=occupied'))).toBe('occupied')
    expect(readUnitStatus(new URLSearchParams('status=deleted'))).toBe('deleted')
    expect(readUnitStatus(new URLSearchParams('status=cualquiera'))).toBe('all')
    expect(readUnitStatus(new URLSearchParams(''))).toBe('all')
  })

  it('el valor por defecto se quita de la URL', () => {
    expect(unitStatusChanges('all')).toEqual({ status: null })
    expect(unitStatusChanges('inactive')).toEqual({ status: 'inactive' })
  })

  it('arma la consulta al servidor solo con lo que tiene valor y acota la búsqueda a 100', () => {
    expect(toUnitListParams('all', '')).toEqual({ status: 'all' })
    expect(toUnitListParams('available', ' A-2 ')).toEqual({ status: 'available', search: 'A-2' })
    expect(toUnitListParams('all', 'x'.repeat(150)).search).toHaveLength(100)
    expect(readUnitSearch(new URLSearchParams(`q=${'y'.repeat(150)}`))).toHaveLength(100)
  })

  it('detecta filtros activos', () => {
    expect(hasActiveUnitFilters('all', '')).toBe(false)
    expect(hasActiveUnitFilters('all', 'a')).toBe(true)
    expect(hasActiveUnitFilters('inactive', '')).toBe(true)
  })
})

describe('filtros de familias en la URL', () => {
  it('lee el estado con los valores del servidor', () => {
    expect(readFamilyStatus(new URLSearchParams('status=with-unit'))).toBe('with-unit')
    expect(readFamilyStatus(new URLSearchParams('status=without-unit'))).toBe('without-unit')
    expect(readFamilyStatus(new URLSearchParams('status=x'))).toBe('all')
  })

  it('cambios de URL y consulta', () => {
    expect(familyStatusChanges('all')).toEqual({ status: null })
    expect(familyStatusChanges('deleted')).toEqual({ status: 'deleted' })
    expect(toFamilyListParams('without-unit', 'rojas')).toEqual({ status: 'without-unit', search: 'rojas' })
    expect(readFamilySearch(new URLSearchParams('q=rojas'))).toBe('rojas')
    expect(hasActiveFamilyFilters('all', ' ')).toBe(false)
    expect(hasActiveFamilyFilters('deleted', '')).toBe(true)
  })
})

describe('fechas de unidades y familias', () => {
  it('formatos en español', () => {
    expect(formatLongDate('2024-03-12T15:00:00.000Z')).toBe('12 de marzo de 2024')
    expect(formatShortDate('2024-03-03T15:00:00.000Z')).toBe('3 mar 2024')
    expect(formatDayMonth('2024-11-03T15:00:00.000Z')).toBe('3 de noviembre')
    expect(formatLongDate(null)).toBeNull()
    expect(formatLongDate('no es una fecha')).toBeNull()
  })

  it('periodo: vigente o cerrado', () => {
    expect(describePeriod('2024-03-12T15:00:00.000Z', null)).toBe('Desde el 12 de marzo de 2024')
    expect(describePeriod('2022-01-10T15:00:00.000Z', '2024-02-15T15:00:00.000Z')).toBe('Enero de 2022 a febrero de 2024')
  })
})
