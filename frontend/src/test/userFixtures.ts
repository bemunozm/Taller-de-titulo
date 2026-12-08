import type { Role } from '@/types/index'
import type { UserCounts, UserListItem, UserPage } from '@/types/userAdmin'

export const SELF_ID = '11111111-1111-4111-8111-111111111111'
export const CAMILA_ID = '22222222-2222-4222-8222-222222222222'
export const SOFIA_ID = '33333333-3333-4333-8333-333333333333'
export const IVAN_ID = '44444444-4444-4444-8444-444444444444'
export const ANON_ID = '55555555-5555-4555-8555-555555555555'

export const ROLE_ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const ROLE_RESIDENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const ROLE_CONCIERGE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const FAMILY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const perm = (name: string) => ({ id: `p-${name}`, name, description: '', module: 'm', action: 'a' })

/** Roles de `GET /roles` con sus permisos (los reales importan para las reglas de rango). */
export const ROLES: Role[] = [
  {
    id: ROLE_ADMIN_ID,
    name: 'Administrador',
    permissions: [perm('users.read'), perm('users.update'), perm('users.create'), perm('condominium.view-all'), perm('visits.read')],
  },
  { id: ROLE_RESIDENT_ID, name: 'Residente', permissions: [perm('visits.read')] },
  { id: ROLE_CONCIERGE_ID, name: 'Conserje', permissions: [perm('users.read'), perm('condominium.view-all'), perm('visits.read')] },
]

export function makeUser(overrides: Partial<UserListItem> = {}): UserListItem {
  return {
    id: CAMILA_ID,
    name: 'Camila Rojas',
    email: 'camila.rojas@correo.cl',
    rut: '15.234.567-4',
    phone: '+56981234567',
    age: 38,
    emailVerified: true,
    status: 'active',
    hasProfilePicture: false,
    createdAt: '2024-03-10T12:00:00.000Z',
    updatedAt: '2024-03-14T12:00:00.000Z',
    activationEmailSentAt: '2024-03-10T12:00:00.000Z',
    activatedAt: '2024-03-14T15:00:00.000Z',
    deletedAt: null,
    deletedById: null,
    deletedBy: null,
    anonymizedAt: null,
    roles: [{ id: ROLE_RESIDENT_ID, name: 'Residente' }],
    family: { id: FAMILY_ID, name: 'Familia Rojas Pérez', unit: { id: 'u-1', identifier: 'Casa 14' } },
    ...overrides,
  }
}

export const SELF = makeUser({
  id: SELF_ID,
  name: 'Benjamín Muñoz',
  email: 'benjamin@correo.cl',
  rut: '12.345.678-5',
  roles: [{ id: ROLE_ADMIN_ID, name: 'Administrador' }],
  family: null,
})
export const CAMILA = makeUser()
export const SOFIA = makeUser({
  id: SOFIA_ID,
  name: 'Sofía Rojas',
  email: 'sofia.rojas@correo.cl',
  rut: '21.456.789-K',
  phone: null,
  age: 19,
  emailVerified: false,
  status: 'pending',
  activatedAt: null,
  activationEmailSentAt: '2026-12-02T12:00:00.000Z',
})
export const IVAN = makeUser({
  id: IVAN_ID,
  name: 'Iván Mella',
  email: 'ivan.mella@correo.cl',
  rut: '12.987.654-9',
  status: 'disabled',
  deletedAt: '2026-12-07T12:00:00.000Z',
  deletedById: SELF_ID,
  deletedBy: { id: SELF_ID, name: 'Benjamín Muñoz' },
  family: { id: FAMILY_ID, name: 'Familia Mella', unit: null },
})
export const ANON = makeUser({
  id: ANON_ID,
  name: 'Usuario eliminado',
  email: 'deleted+55555555@vigilia.invalid',
  rut: null,
  phone: null,
  age: null,
  status: 'anonymized',
  anonymizedAt: '2026-01-06T12:00:00.000Z',
  deletedAt: '2025-12-07T12:00:00.000Z',
  roles: [],
  family: null,
})

export const COUNTS: UserCounts = { all: 142, active: 128, pending: 9, disabled: 4, anonymized: 1 }

export function makePage(items: UserListItem[], overrides: Partial<UserPage> = {}): UserPage {
  return { items, total: items.length, counts: COUNTS, page: 1, limit: 25, view: 'detail', ...overrides }
}
