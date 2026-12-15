import { describe, expect, it } from 'vitest'
import { ANON, CAMILA, IVAN, makeUser, ROLE_ADMIN_ID, ROLES, SELF, SELF_ID, SOFIA } from '@/test/userFixtures'
import {
  getUserActions,
  HIERARCHY_NOTICE,
  READ_ONLY_NOTICE,
  SELF_NOTICE,
  SELF_SUPER_ADMIN_NOTICE,
  STAFF_ERASE_NOTICE,
  type UserActionActor,
} from './userActions'

const ADMIN_PERMISSIONS = ['users.read', 'users.update', 'users.create', 'condominium.view-all', 'visits.read']

function actor(overrides: Partial<UserActionActor> = {}): UserActionActor {
  return { id: SELF_ID, isSuperAdmin: false, permissions: ADMIN_PERMISSIONS, canUpdate: true, canErase: true, ...overrides }
}

describe('getUserActions', () => {
  it('cuenta activa: editar y deshabilitar', () => {
    expect(getUserActions(CAMILA, actor(), ROLES)).toMatchObject({ edit: true, disable: true, enable: false, resend: false, erase: false, notice: null })
  })

  it('por activar: además reenviar el correo', () => {
    expect(getUserActions(SOFIA, actor(), ROLES)).toMatchObject({ edit: true, disable: true, resend: true })
  })

  it('deshabilitada: habilitar y, con privacy.manage, borrar sus datos; no se edita', () => {
    expect(getUserActions(IVAN, actor(), ROLES)).toMatchObject({ edit: false, disable: false, enable: true, erase: true })
  })

  it('deshabilitada sin privacy.manage: no se ofrece borrar sus datos', () => {
    expect(getUserActions(IVAN, actor({ canErase: false }), ROLES)).toMatchObject({ enable: true, erase: false })
  })

  it('anonimizada: ninguna acción y sin aviso', () => {
    expect(getUserActions(ANON, actor(), ROLES)).toMatchObject({ edit: false, disable: false, enable: false, resend: false, erase: false, notice: null })
  })

  it('sin users.update: nada, y lo dice', () => {
    expect(getUserActions(CAMILA, actor({ canUpdate: false }), ROLES)).toMatchObject({ edit: false, disable: false, notice: READ_ONLY_NOTICE })
  })

  it('una cuenta con permisos que el actor no tiene: ninguna acción y el motivo', () => {
    const limited = actor({ permissions: ['users.read', 'users.update'] })
    const result = getUserActions(makeUser({ roles: [{ id: ROLE_ADMIN_ID, name: 'Administrador' }] }), limited, ROLES)
    expect(result).toMatchObject({ edit: false, disable: false, enable: false, resend: false, erase: false, notice: HIERARCHY_NOTICE })
  })

  it('el super administrador se salta las reglas de rango', () => {
    const result = getUserActions(makeUser({ roles: [{ id: ROLE_ADMIN_ID, name: 'Administrador' }] }), actor({ isSuperAdmin: true, permissions: [] }), ROLES)
    expect(result).toMatchObject({ edit: true, disable: true })
  })

  it('la propia cuenta: se edita pero no se deshabilita, con el aviso de sus roles', () => {
    expect(getUserActions(SELF, actor(), ROLES)).toMatchObject({ isSelf: true, edit: true, disable: false, notice: SELF_NOTICE })
    expect(getUserActions(SELF, actor({ isSuperAdmin: true }), ROLES)).toMatchObject({ disable: false, notice: SELF_SUPER_ADMIN_NOTICE })
  })

  it('una cuenta de personal deshabilitada solo la borra el super administrador', () => {
    const staff = makeUser({ id: 'staff', status: 'disabled', deletedAt: '2026-12-01T00:00:00Z', roles: [{ id: ROLES[2].id, name: 'Conserje' }] })
    const asAdmin = getUserActions(staff, actor(), ROLES)
    expect(asAdmin).toMatchObject({ enable: true, erase: false, notice: STAFF_ERASE_NOTICE })
    expect(getUserActions(staff, actor({ isSuperAdmin: true }), ROLES).erase).toBe(true)
  })

  it('un residente deshabilitado sí lo borra un administrador', () => {
    expect(getUserActions(IVAN, actor(), ROLES).erase).toBe(true)
  })
})
