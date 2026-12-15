import { describe, expect, it } from 'vitest'
import { makeFamily } from '@/test/householdFixtures'
import { familyUnitLabel, memberSubtitle, previousUnitLabel, unitOptionLabel } from './familyDisplay'
import { EMPTY_FAMILY_FORM, familyFormSchema, familyToFormValues, toCreateFamilyPayload, toUpdateFamilyPayload } from './familyForm'

describe('familyFormSchema (límites del contrato)', () => {
  it('el nombre es obligatorio', () => {
    const result = familyFormSchema.safeParse({ ...EMPTY_FAMILY_FORM, name: '  ' })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('Escribe el nombre de la familia.')
  })

  it('nombre hasta 128 caracteres y descripción hasta 256', () => {
    expect(familyFormSchema.safeParse({ ...EMPTY_FAMILY_FORM, name: 'N'.repeat(128) }).success).toBe(true)
    expect(familyFormSchema.safeParse({ ...EMPTY_FAMILY_FORM, name: 'N'.repeat(129) }).success).toBe(false)
    expect(familyFormSchema.safeParse({ ...EMPTY_FAMILY_FORM, name: 'Rojas', description: 'D'.repeat(256) }).success).toBe(true)
    expect(familyFormSchema.safeParse({ ...EMPTY_FAMILY_FORM, name: 'Rojas', description: 'D'.repeat(257) }).success).toBe(false)
  })
})

describe('payloads de familia', () => {
  it('crear: lo vacío no se envía', () => {
    expect(toCreateFamilyPayload({ ...EMPTY_FAMILY_FORM, name: ' Familia Soto ', description: ' ', unitId: '' })).toEqual({ name: 'Familia Soto' })
    expect(toCreateFamilyPayload({ ...EMPTY_FAMILY_FORM, name: 'Soto', description: 'Arrendatarios', unitId: 'u-1' }, 'org-1')).toEqual({
      name: 'Soto',
      description: 'Arrendatarios',
      unitId: 'u-1',
      organizationId: 'org-1',
    })
  })

  it('editar: "Sin unidad" envía unitId null de verdad cuando la familia tenía una', () => {
    expect(toUpdateFamilyPayload({ ...EMPTY_FAMILY_FORM, name: 'Rojas', unitId: '' }, 'u-14')).toEqual({
      name: 'Rojas',
      description: null,
      unitId: null,
    })
  })

  it('editar: la unidad solo viaja si cambió', () => {
    expect(toUpdateFamilyPayload({ ...EMPTY_FAMILY_FORM, name: 'Rojas', description: 'Propietarios', unitId: 'u-14' }, 'u-14')).toEqual({
      name: 'Rojas',
      description: 'Propietarios',
    })
    expect(toUpdateFamilyPayload({ ...EMPTY_FAMILY_FORM, name: 'Rojas', unitId: 'u-15' }, 'u-14').unitId).toBe('u-15')
    expect('unitId' in toUpdateFamilyPayload({ ...EMPTY_FAMILY_FORM, name: 'Rojas', unitId: '' }, null)).toBe(false)
  })

  it('el formulario de edición parte de la familia y tolera unidad nula', () => {
    expect(familyToFormValues(makeFamily())).toMatchObject({ name: 'Familia Rojas Pérez', description: 'Propietarios' })
    expect(familyToFormValues(makeFamily({ unit: null, description: null }))).toMatchObject({ unitId: '', description: '' })
  })
})

describe('familyDisplay', () => {
  it('nombra la unidad: casa o identificador; sin unidad, null', () => {
    expect(familyUnitLabel(makeFamily().unit)).toBe('Casa 14')
    expect(familyUnitLabel({ id: 'u', identifier: 'A-101', type: 'Departamento' })).toBe('A-101')
    expect(familyUnitLabel(null)).toBeNull()
    expect(familyUnitLabel(undefined)).toBeNull()
  })

  it('opción del selector de unidad', () => {
    expect(unitOptionLabel({ identifier: 'A-201', type: 'Departamento', floor: 2 })).toBe('A-201 · Departamento · Piso 2')
    expect(unitOptionLabel({ identifier: 'B-12', type: 'Bodega', floor: -1 })).toBe('B-12 · Bodega · Subterráneo 1')
  })

  it('subtítulo de un miembro: correo, "Aún no activa su cuenta" o nada', () => {
    expect(memberSubtitle({ id: 'a', name: 'A', email: 'a@x.cl' })).toBe('a@x.cl')
    expect(memberSubtitle({ id: 'a', name: 'A', email: 'a@x.cl', status: 'pending' })).toBe('Aún no activa su cuenta')
    expect(memberSubtitle({ id: 'a', name: 'A', emailVerified: false })).toBe('Aún no activa su cuenta')
    expect(memberSubtitle({ id: 'a', name: 'A' })).toBeNull()
  })

  it('unidad anterior: "Casa 9" para casas', () => {
    expect(previousUnitLabel({ unitIdentifier: '9', unitType: 'Casa' })).toBe('Casa 9')
    expect(previousUnitLabel({ unitIdentifier: 'A-101', unitType: 'Departamento' })).toBe('A-101')
  })
})
