import { describe, expect, it } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { GARDEN_ROLE, makePermission, makeRole, SUPER_ROLE } from '@/test/roleFixtures'
import {
  baseRoleToFormValues,
  emptyRoleForm,
  isDuplicateNameError,
  NAME_REQUIRED_MESSAGE,
  offerableIdsOf,
  ROLE_LIMITS,
  roleFormSchema,
  roleToFormValues,
  sameSelection,
  sortIds,
  toRolePayload,
} from './roleForm'

describe('roleForm: validación', () => {
  it('el nombre es obligatorio y se recorta', () => {
    const empty = roleFormSchema.safeParse({ ...emptyRoleForm(), name: '   ' })
    expect(empty.success).toBe(false)
    expect(empty.error?.issues[0].message).toBe(NAME_REQUIRED_MESSAGE)
    const trimmed = roleFormSchema.parse({ ...emptyRoleForm(), name: '  Jardinería  ' })
    expect(trimmed.name).toBe('Jardinería')
  })

  it('respeta los límites del servidor: 100 y 255', () => {
    expect(roleFormSchema.safeParse({ ...emptyRoleForm(), name: 'a'.repeat(ROLE_LIMITS.name) }).success).toBe(true)
    expect(roleFormSchema.safeParse({ ...emptyRoleForm(), name: 'a'.repeat(ROLE_LIMITS.name + 1) }).success).toBe(false)
    expect(roleFormSchema.safeParse({ ...emptyRoleForm(), name: 'x', description: 'b'.repeat(ROLE_LIMITS.description) }).success).toBe(true)
    const long = roleFormSchema.safeParse({ ...emptyRoleForm(), name: 'x', description: 'b'.repeat(ROLE_LIMITS.description + 1) })
    expect(long.success).toBe(false)
    expect(long.error?.issues[0].message).toBe('La descripción no puede tener más de 255 caracteres.')
  })
})

describe('roleForm: valores iniciales', () => {
  it('editar: el rol con sus permisos ordenados, sin los de plataforma', () => {
    const values = roleToFormValues(SUPER_ROLE)
    expect(values.permissionIds).not.toContain('perm-platform.manage-hubs')
    expect(values.permissionIds).toEqual(sortIds(values.permissionIds))
    expect(values.baseRoleId).toBe('')
    expect(roleToFormValues(makeRole({ description: null })).description).toBe('')
  })

  it('duplicar: parte con los permisos del rol y sin su nombre ni su descripción', () => {
    const values = baseRoleToFormValues(GARDEN_ROLE)
    expect(values).toMatchObject({ name: '', description: '', baseRoleId: GARDEN_ROLE.id })
    expect(values.permissionIds).toEqual(offerableIdsOf(GARDEN_ROLE))
  })

  it('en blanco: sin nada elegido', () => {
    expect(emptyRoleForm()).toEqual({ name: '', description: '', baseRoleId: '', permissionIds: [] })
  })

  it('sortIds quita repetidos y deja siempre el mismo orden', () => {
    expect(sortIds(['b', 'a', 'b'])).toEqual(['a', 'b'])
    expect(sameSelection(['a', 'b'], ['b', 'a'])).toBe(true)
    expect(sameSelection(['a'], ['a', 'b'])).toBe(false)
  })
})

describe('roleForm: cuerpo de la llamada', () => {
  const original = roleToFormValues(GARDEN_ROLE)

  it('crear: nombre recortado, descripción solo si hay y siempre los permisos', () => {
    expect(toRolePayload({ name: ' Bodega ', description: '  ', baseRoleId: '', permissionIds: ['b', 'a'] }, null)).toEqual({
      name: 'Bodega',
      permissionIds: ['a', 'b'],
    })
    expect(toRolePayload({ name: 'Bodega', description: 'Pedidos', baseRoleId: '', permissionIds: [] }, null)).toEqual({
      name: 'Bodega',
      description: 'Pedidos',
      permissionIds: [],
    })
  })

  it('editar sin tocar los permisos: no los manda (así no se pierden los de plataforma de un rol antiguo)', () => {
    const payload = toRolePayload({ ...original, name: 'Jardinería y paisajismo' }, original)
    expect(payload).toEqual({ name: 'Jardinería y paisajismo', description: original.description })
    expect('permissionIds' in payload).toBe(false)
  })

  it('editar cambiando los permisos: los manda todos, ordenados', () => {
    const payload = toRolePayload({ ...original, permissionIds: [...original.permissionIds, 'perm-vehicles.read'] }, original)
    expect(payload.permissionIds).toEqual(sortIds([...original.permissionIds, 'perm-vehicles.read']))
  })

  it('editar y vaciar la descripción manda vacío para borrarla', () => {
    expect(toRolePayload({ ...original, description: '  ' }, original).description).toBe('')
  })

  it('un rol sin permisos de plataforma en el formulario no inventa cambios', () => {
    const legacy = makeRole({ permissions: [makePermission('visits.read'), makePermission('platform.manage-hubs')] })
    const defaults = roleToFormValues(legacy)
    expect(defaults.permissionIds).toEqual(['perm-visits.read'])
    expect(sameSelection(defaults.permissionIds, ['perm-visits.read'])).toBe(true)
  })
})

describe('roleForm: nombre repetido', () => {
  it('reconoce el 400 del servidor y nada más', () => {
    expect(isDuplicateNameError(new ApiError('Ya existe un rol con ese nombre.', 400))).toBe(true)
    expect(isDuplicateNameError(new ApiError('Ya existe un rol con ese nombre.', 409))).toBe(false)
    expect(isDuplicateNameError(new ApiError('El nombre del rol es obligatorio', 400))).toBe(false)
    expect(isDuplicateNameError(new Error('Ya existe un rol con ese nombre.'))).toBe(false)
  })
})
