import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VEHICLE_FILTERS,
  hasActiveVehicleFilters,
  readVehicleFilters,
  toListParams,
  vehicleFilterChanges,
} from './vehicleFilters'

describe('readVehicleFilters', () => {
  it('sin parámetros: todos, sin inactivos, por actividad', () => {
    expect(readVehicleFilters(new URLSearchParams())).toEqual(DEFAULT_VEHICLE_FILTERS)
  })

  it('lee grupo, inactivos y orden', () => {
    expect(readVehicleFilters(new URLSearchParams('group=visits&inactive=1&sort=plate'))).toEqual({
      group: 'visits',
      inactive: true,
      sort: 'plate',
    })
  })

  it('un valor desconocido vuelve al inicial: nunca llega al servidor (daría 400)', () => {
    expect(readVehicleFilters(new URLSearchParams('group=todos&inactive=si&sort=edad'))).toEqual(DEFAULT_VEHICLE_FILTERS)
  })
})

describe('vehicleFilterChanges', () => {
  it('los valores por defecto se quitan de la URL', () => {
    expect(vehicleFilterChanges(DEFAULT_VEHICLE_FILTERS)).toEqual({ group: null, inactive: null, sort: null })
  })

  it('los demás se escriben', () => {
    expect(vehicleFilterChanges({ group: 'service', inactive: true, sort: 'recent' })).toEqual({
      group: 'service',
      inactive: '1',
      sort: 'recent',
    })
  })
})

describe('toListParams', () => {
  it('solo viajan los parámetros presentes (uno vacío es un 400)', () => {
    expect(toListParams(DEFAULT_VEHICLE_FILTERS, '')).toEqual({ sort: 'activity' })
    expect(toListParams(DEFAULT_VEHICLE_FILTERS, '   ')).toEqual({ sort: 'activity' })
  })

  it('grupo, inactivos y búsqueda recortada', () => {
    expect(toListParams({ group: 'residents', inactive: true, sort: 'plate' }, '  kjtr ')).toEqual({
      sort: 'plate',
      group: 'residents',
      active: false,
      search: 'kjtr',
    })
  })

  it('la búsqueda no pasa de 100 caracteres', () => {
    expect(toListParams(DEFAULT_VEHICLE_FILTERS, 'a'.repeat(150)).search).toHaveLength(100)
  })
})

describe('hasActiveVehicleFilters', () => {
  it('el orden no cuenta como filtro', () => {
    expect(hasActiveVehicleFilters({ group: null, inactive: false, sort: 'plate' }, '')).toBe(false)
    expect(hasActiveVehicleFilters({ group: 'visits', inactive: false, sort: 'activity' }, '')).toBe(true)
    expect(hasActiveVehicleFilters(DEFAULT_VEHICLE_FILTERS, 'kj')).toBe(true)
  })
})
