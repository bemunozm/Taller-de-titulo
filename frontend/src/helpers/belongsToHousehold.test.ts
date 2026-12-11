import { describe, expect, it } from 'vitest'
import { belongsToHousehold } from './belongsToHousehold'

describe('belongsToHousehold', () => {
  it('es true con familyId', () => {
    expect(belongsToHousehold({ familyId: 'fam-1' })).toBe(true)
  })

  it('respalda con family.id cuando falta familyId', () => {
    expect(belongsToHousehold({ family: { id: 'fam-1' } })).toBe(true)
    expect(belongsToHousehold({ familyId: null, family: { id: 'fam-1' } })).toBe(true)
  })

  it('es false sin familia, con valores vacíos o sin sesión', () => {
    expect(belongsToHousehold({ familyId: null })).toBe(false)
    expect(belongsToHousehold({ familyId: null, family: null })).toBe(false)
    expect(belongsToHousehold({ familyId: '  ' })).toBe(false)
    expect(belongsToHousehold({})).toBe(false)
    expect(belongsToHousehold(undefined)).toBe(false)
    expect(belongsToHousehold(null)).toBe(false)
  })
})
