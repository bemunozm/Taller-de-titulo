import { describe, expect, it } from 'vitest'
import { describeCameraReach, describePeopleCount, describePeopleWithRole, describeRoleInUse } from './roleDisplay'

describe('roleDisplay', () => {
  it('cuenta personas en singular, plural y cero', () => {
    expect(describePeopleCount(0)).toBe('Sin personas')
    expect(describePeopleCount(1)).toBe('1 persona')
    expect(describePeopleCount(186)).toBe('186 personas')
    expect(describePeopleWithRole(1)).toBe('persona con este rol')
    expect(describePeopleWithRole(12)).toBe('personas con este rol')
  })

  it('explica por qué no se puede eliminar con las mismas frases del servidor', () => {
    expect(describeRoleInUse(1, 0)).toBe('Lo tiene 1 persona. Cámbiale el rol antes de eliminarlo.')
    expect(describeRoleInUse(3, 0)).toBe('Lo tienen 3 personas. Cámbiales el rol antes de eliminarlo.')
    expect(describeRoleInUse(0, 1)).toBe('Lo usa 1 cámara. Quítalo de esa cámara antes de eliminarlo.')
    expect(describeRoleInUse(0, 4)).toBe('Lo usan 4 cámaras. Quítalo de esas cámaras antes de eliminarlo.')
    expect(describeRoleInUse(3, 2)).toBe(
      'Lo tienen 3 personas y lo usan 2 cámaras. Cámbiales el rol y quítalo de esas cámaras antes de eliminarlo.',
    )
    expect(describeRoleInUse(0, 0)).toBe('')
  })

  it('el alcance de cámaras: "X de Y" o, sin cámaras, una frase aparte', () => {
    expect(describeCameraReach(9, 14)).toEqual({ value: '9 de 14', caption: 'cámaras que puede ver' })
    expect(describeCameraReach(0, 0)).toEqual({ value: 'Ninguna', caption: 'cámaras registradas' })
  })
})
