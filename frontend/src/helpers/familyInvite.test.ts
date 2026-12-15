import { describe, expect, it } from 'vitest'
import { EMPTY_INVITE_FORM, describeHouseholdSize, hasInvitedSomeone, inviteMemberSchema, isHouseholdFull, toInvitePayload } from './familyInvite'
import { USER_AGE_MAX, USER_AGE_MIN, USER_NAME_MAX } from './userForm'

const VALID = { ...EMPTY_INVITE_FORM, name: 'Pedro Rojas', rut: '12.345.678-5', email: 'pedro@correo.cl' }

/** Primer mensaje de cada campo (es el que muestra el formulario). */
function issues(values: typeof VALID) {
  const result = inviteMemberSchema.safeParse(values)
  if (result.success) return []
  const first = new Map<string, string>()
  for (const issue of result.error.issues) {
    const path = issue.path.join('.')
    if (!first.has(path)) first.set(path, issue.message)
  }
  return [...first.entries()]
}

describe('inviteMemberSchema (mismos límites que el alta de usuarios)', () => {
  it('acepta lo mínimo: nombre, RUT y correo', () => {
    expect(issues(VALID)).toEqual([])
  })

  it('exige nombre, RUT y correo en español', () => {
    expect(issues(EMPTY_INVITE_FORM)).toEqual([
      ['name', 'Escribe el nombre completo.'],
      ['rut', 'Escribe el RUT.'],
      ['email', 'Escribe el correo.'],
    ])
  })

  it('valida el dígito verificador del RUT, el correo y el largo del nombre', () => {
    expect(issues({ ...VALID, rut: '12.345.678-9' })).toEqual([['rut', 'Ese RUT no es válido. Ejemplo: 12.345.678-5.']])
    expect(issues({ ...VALID, email: 'sin-arroba' })).toEqual([['email', 'Ese correo no es válido.']])
    expect(issues({ ...VALID, name: 'a'.repeat(USER_NAME_MAX + 1) })).toEqual([['name', `El nombre no puede tener más de ${USER_NAME_MAX} caracteres.`]])
  })

  it('valida teléfono y edad cuando se escriben', () => {
    expect(issues({ ...VALID, phone: '123' })).toEqual([['phone', 'Escribe un teléfono válido, por ejemplo +56 9 1234 5678 o 22 345 6789.']])
    expect(issues({ ...VALID, age: String(USER_AGE_MIN - 1) })).toEqual([['age', `La edad mínima es ${USER_AGE_MIN} años.`]])
    expect(issues({ ...VALID, age: String(USER_AGE_MAX + 1) })).toEqual([['age', `La edad máxima es ${USER_AGE_MAX} años.`]])
    expect(issues({ ...VALID, age: '3.5' })).toEqual([['age', 'La edad debe ser un número entero.']])
    expect(issues({ ...VALID, phone: '+56 9 1234 5678', age: '34' })).toEqual([])
  })
})

describe('toInvitePayload', () => {
  it('envía solo lo del contrato y normaliza el teléfono', () => {
    expect(toInvitePayload(VALID)).toEqual({ rut: '12.345.678-5', name: 'Pedro Rojas', email: 'pedro@correo.cl' })
    expect(toInvitePayload({ ...VALID, name: ' Pedro Rojas ', phone: '9 1234 5678', age: '34' })).toEqual({
      rut: '12.345.678-5',
      name: 'Pedro Rojas',
      email: 'pedro@correo.cl',
      phone: '+56912345678',
      age: 34,
    })
  })
})

describe('tope de personas del hogar', () => {
  it('bloquea solo cuando hay tope y se alcanzó', () => {
    expect(isHouseholdFull(4, 4)).toBe(true)
    expect(isHouseholdFull(3, 4)).toBe(false)
    expect(isHouseholdFull(10, null)).toBe(false)
  })

  it('describe el tamaño con o sin tope', () => {
    expect(describeHouseholdSize(1, null)).toBe('1 persona')
    expect(describeHouseholdSize(3, null)).toBe('3 personas')
    expect(describeHouseholdSize(3, 6)).toBe('3 de 6 personas')
  })
})

describe('hasInvitedSomeone', () => {
  const members = (...statuses: Array<'active' | 'pending' | 'disabled'>) =>
    statuses.map((status, index) => ({ id: index === 0 ? 'me' : `m${index}`, status }))

  it('es falso con el titular solo y sin solicitudes', () => {
    expect(hasInvitedSomeone({ members: members('active'), headUserId: 'me', pendingInvitations: 0 }, 'me')).toBe(false)
  })

  it('cuenta a otra persona vigente (activa o por activar) o una solicitud pendiente, no a los deshabilitados', () => {
    expect(hasInvitedSomeone({ members: members('active', 'pending'), headUserId: 'me', pendingInvitations: 0 }, 'me')).toBe(true)
    expect(hasInvitedSomeone({ members: members('active', 'disabled'), headUserId: 'me', pendingInvitations: 0 }, 'me')).toBe(false)
    expect(hasInvitedSomeone({ members: members('active'), headUserId: 'me', pendingInvitations: 1 }, 'me')).toBe(true)
  })
})
