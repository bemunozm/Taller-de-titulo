import { describe, expect, it } from 'vitest'
import { getVehicleActions } from './vehicleActions'

const ADMIN = { canUpdate: true, canDelete: true, canViewAll: true }
const CONCIERGE = { canUpdate: true, canDelete: false, canViewAll: true }
const SECURITY = { canUpdate: false, canDelete: false, canViewAll: true }
const RESIDENT = { canUpdate: true, canDelete: true, canViewAll: false }

describe('getVehicleActions', () => {
  it('administración: todo, también sobre un inactivo', () => {
    expect(getVehicleActions({ active: true }, ADMIN)).toEqual({ edit: true, toggle: true, remove: true })
    expect(getVehicleActions({ active: false }, ADMIN)).toEqual({ edit: true, toggle: true, remove: true })
  })

  it('portería edita y desactiva pero no elimina (sin vehicles.delete)', () => {
    expect(getVehicleActions({ active: true }, CONCIERGE)).toEqual({ edit: true, toggle: true, remove: false })
  })

  it('seguridad (solo lectura): ninguna acción', () => {
    expect(getVehicleActions({ active: true }, SECURITY)).toEqual({ edit: false, toggle: false, remove: false })
  })

  it('residente: sobre uno activo hace todo; sobre uno inactivo no reactiva ni elimina', () => {
    expect(getVehicleActions({ active: true }, RESIDENT)).toEqual({ edit: true, toggle: true, remove: true })
    expect(getVehicleActions({ active: false }, RESIDENT)).toEqual({ edit: true, toggle: false, remove: false })
  })

  it('un vehículo sin estado (null) cuenta como activo', () => {
    expect(getVehicleActions({ active: null }, RESIDENT).toggle).toBe(true)
  })
})
