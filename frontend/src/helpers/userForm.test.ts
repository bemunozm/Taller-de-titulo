import { describe, expect, it } from 'vitest'
import { CAMILA, ROLE_ADMIN_ID, ROLE_RESIDENT_ID } from '@/test/userFixtures'
import {
  EMPTY_USER_FORM,
  formatPhoneDisplay,
  normalizePhone,
  toCreatePayload,
  toUpdatePayload,
  toUserFormValues,
  userFormSchema,
  type UserFormValues,
} from './userForm'

function values(overrides: Partial<UserFormValues> = {}): UserFormValues {
  return { ...EMPTY_USER_FORM, name: 'Nicolás Castro', rut: '12.345.678-5', email: 'nicolas@correo.cl', roleIds: [ROLE_RESIDENT_ID], ...overrides }
}

function messages(input: UserFormValues): Record<string, string> {
  const result = userFormSchema.safeParse(input)
  if (result.success) return {}
  const first: Record<string, string> = {}
  for (const issue of result.error.issues) first[String(issue.path[0])] ??= issue.message
  return first
}

describe('normalizePhone', () => {
  it.each([
    ['+56 9 8123 4567', '+56981234567'],
    ['9 8123 4567', '+56981234567'],
    ['56981234567', '+56981234567'],
    ['+34 612 345 678', '+34612345678'],
    // Fijos chilenos: Santiago (2) y regiones (dos dígitos de área), con o sin el prefijo del país.
    ['22 345 6789', '+56223456789'],
    ['2 2345 6789', '+56223456789'],
    ['41 234 5678', '+56412345678'],
    ['56223456789', '+56223456789'],
    ['+56 22 345 6789', '+56223456789'],
    ['12 345 6789', null],
    ['22 345 678', null],
    ['', null],
    ['12345', null],
    ['abc', null],
    ['+56 9 8123 4567 8901 22', null],
  ])('%s -> %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected)
  })

  it('se muestra con el formato chileno', () => {
    expect(formatPhoneDisplay('+56981234567')).toBe('+56 9 8123 4567')
    expect(formatPhoneDisplay('+56223456789')).toBe('+56 2 2345 6789')
    expect(formatPhoneDisplay('+56412345678')).toBe('+56 41 234 5678')
    expect(formatPhoneDisplay('+34612345678')).toBe('+34612345678')
    expect(formatPhoneDisplay(null)).toBe('')
  })
})

describe('userFormSchema', () => {
  it('acepta un formulario completo y uno con solo lo obligatorio', () => {
    expect(messages(values())).toEqual({})
    expect(messages(values({ phone: '+56 9 8123 4567', age: '30', familyId: 'x' }))).toEqual({})
  })

  it('mensajes en español para lo obligatorio', () => {
    expect(messages(EMPTY_USER_FORM)).toMatchObject({
      name: 'Escribe el nombre completo.',
      rut: 'Escribe el RUT.',
      email: 'Escribe el correo.',
      roleIds: 'Elige al menos un rol.',
    })
  })

  it('RUT chileno con dígito verificador, correo y largo del nombre', () => {
    expect(messages(values({ rut: '12.345.678-9' })).rut).toBe('Ese RUT no es válido. Ejemplo: 12.345.678-5.')
    expect(messages(values({ email: 'sin-arroba' })).email).toBe('Ese correo no es válido.')
    expect(messages(values({ name: 'a'.repeat(101) })).name).toBe('El nombre no puede tener más de 100 caracteres.')
  })

  it('teléfono inválido (en español, no el mensaje por defecto)', () => {
    expect(messages(values({ phone: '123' })).phone).toBe('Escribe un teléfono válido, por ejemplo +56 9 1234 5678 o 22 345 6789.')
  })

  it('edad: entero entre 16 y 100', () => {
    expect(messages(values({ age: '15' })).age).toBe('La edad mínima es 16 años.')
    expect(messages(values({ age: '101' })).age).toBe('La edad máxima es 100 años.')
    expect(messages(values({ age: '30.5' })).age).toBe('La edad debe ser un número entero.')
    expect(messages(values({ age: 'abc' })).age).toBe('La edad debe ser un número entero.')
    expect(messages(values({ age: '16' })).age).toBeUndefined()
    expect(messages(values({ age: '100' })).age).toBeUndefined()
  })
})

describe('toCreatePayload', () => {
  it('solo envía lo que tiene valor', () => {
    expect(toCreatePayload(values(), { sendOrganization: false })).toEqual({
      name: 'Nicolás Castro',
      email: 'nicolas@correo.cl',
      rut: '12.345.678-5',
      roleIds: [ROLE_RESIDENT_ID],
    })
  })

  it('teléfono normalizado, edad numérica, familia y condominio (solo el super administrador)', () => {
    const full = values({ phone: '9 8123 4567', age: '30', familyId: 'fam-1', organizationId: 'org-1' })
    expect(toCreatePayload(full, { sendOrganization: true })).toMatchObject({ phone: '+56981234567', age: 30, familyId: 'fam-1', organizationId: 'org-1' })
    expect(toCreatePayload(full, { sendOrganization: false })).not.toHaveProperty('organizationId')
  })
})

describe('toUpdatePayload', () => {
  const options = { canChangeEmail: false, canChangeRoles: true }

  it('sin cambios no hay nada que enviar', () => {
    expect(toUpdatePayload(toUserFormValues(CAMILA), CAMILA, options)).toEqual({})
  })

  it('vaciar familia, teléfono y edad envía null', () => {
    const emptied = { ...toUserFormValues(CAMILA), familyId: '', phone: '', age: '' }
    expect(toUpdatePayload(emptied, CAMILA, options)).toEqual({ familyId: null, phone: null, age: null })
  })

  it('solo viaja lo que cambió', () => {
    const changed = { ...toUserFormValues(CAMILA), name: 'Camila R.', age: '40' }
    expect(toUpdatePayload(changed, CAMILA, options)).toEqual({ name: 'Camila R.', age: 40 })
  })

  it('el correo solo lo cambia el super administrador y los roles solo si cambiaron', () => {
    const changed = { ...toUserFormValues(CAMILA), email: 'otra@correo.cl', roleIds: [ROLE_ADMIN_ID] }
    expect(toUpdatePayload(changed, CAMILA, options)).toEqual({ roleIds: [ROLE_ADMIN_ID] })
    expect(toUpdatePayload(changed, CAMILA, { canChangeEmail: true, canChangeRoles: false })).toEqual({ email: 'otra@correo.cl' })
  })
})

describe('titular del hogar al crear', () => {
  const values = {
    ...EMPTY_USER_FORM,
    name: 'Ana Pérez',
    rut: '12.345.678-5',
    email: 'ana@correo.cl',
    roleIds: ['r1'],
  }

  it('con familia y la casilla marcada envía isHouseholdHead', () => {
    expect(toCreatePayload({ ...values, familyId: 'f1', isHouseholdHead: true }, { sendOrganization: false })).toMatchObject({
      familyId: 'f1',
      isHouseholdHead: true,
    })
  })

  it('sin familia la casilla no cuenta (el servidor exige familyId)', () => {
    expect(toCreatePayload({ ...values, familyId: '', isHouseholdHead: true }, { sendOrganization: false })).not.toHaveProperty('isHouseholdHead')
  })

  it('sin marcar no envía el campo', () => {
    expect(toCreatePayload({ ...values, familyId: 'f1' }, { sendOrganization: false })).not.toHaveProperty('isHouseholdHead')
  })
})
