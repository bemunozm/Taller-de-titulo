import { describe, expect, it } from 'vitest'
import { householdUnitLabel } from './household'

describe('householdUnitLabel', () => {
  it('un identificador solo numérico es una casa: "Casa 14", no "14"', () => {
    expect(householdUnitLabel({ id: 'un-1', identifier: '14' })).toBe('Casa 14')
    expect(householdUnitLabel('14')).toBe('Casa 14')
  })

  it('con el tipo conocido sigue la regla de Familias: casa sin bloque lleva "Casa", lo demás el identificador', () => {
    expect(householdUnitLabel({ identifier: '14', type: 'Casa' })).toBe('Casa 14')
    expect(householdUnitLabel({ identifier: 'A-101', type: 'Departamento', block: 'A' })).toBe('A-101')
    expect(householdUnitLabel({ identifier: '304', type: 'Departamento' })).toBe('304')
    expect(householdUnitLabel({ identifier: 'B-12', type: 'Casa', block: 'B' })).toBe('B-12')
  })

  it('los identificadores con letras o que ya dicen "Casa" no se tocan', () => {
    expect(householdUnitLabel({ identifier: 'A-101' })).toBe('A-101')
    expect(householdUnitLabel({ identifier: 'Casa 14' })).toBe('Casa 14')
    expect(householdUnitLabel({ identifier: 'Casa 14', type: 'casa' })).toBe('Casa 14')
  })

  it('sin identificador usa tipo y número; sin nada legible, null', () => {
    expect(householdUnitLabel({ number: '12', type: 'Depto' })).toBe('Depto 12')
    expect(householdUnitLabel({ number: '12' })).toBe('12')
    expect(householdUnitLabel({})).toBeNull()
    expect(householdUnitLabel(null)).toBeNull()
    expect(householdUnitLabel('  ')).toBeNull()
  })
})
