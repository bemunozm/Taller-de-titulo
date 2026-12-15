import { describe, expect, it } from 'vitest'
import { ACTIVE_ROLES } from '@/test/roleFixtures'
import {
  countRoles,
  DEFAULT_ROLE_TYPE,
  filterRoles,
  isRoleTypeFilter,
  readRoleSearch,
  readRoleType,
  ROLE_PARAMS,
  ROLE_SEARCH_MAX_LENGTH,
  roleTypeChanges,
} from './roleFilters'

describe('roleFilters: estado en la URL', () => {
  it('lee el tipo; un valor desconocido vuelve a "todos"', () => {
    expect(readRoleType(new URLSearchParams('type=custom'))).toBe('custom')
    expect(readRoleType(new URLSearchParams('type=deleted'))).toBe('deleted')
    expect(readRoleType(new URLSearchParams('type=otra'))).toBe(DEFAULT_ROLE_TYPE)
    expect(readRoleType(new URLSearchParams(''))).toBe('all')
  })

  it('reconoce los cuatro tipos y nada más', () => {
    expect(['all', 'system', 'custom', 'deleted'].every(isRoleTypeFilter)).toBe(true)
    expect(isRoleTypeFilter('x')).toBe(false)
    expect(isRoleTypeFilter(null)).toBe(false)
  })

  it('el texto buscado se recorta y se limita', () => {
    expect(readRoleSearch(new URLSearchParams('q=%20%20conserje%20'))).toBe('conserje')
    expect(readRoleSearch(new URLSearchParams(`q=${'a'.repeat(300)}`))).toHaveLength(ROLE_SEARCH_MAX_LENGTH)
  })

  it('"todos" se quita de la URL; los demás tipos se escriben', () => {
    expect(roleTypeChanges('all')).toEqual({ [ROLE_PARAMS.type]: null })
    expect(roleTypeChanges('custom')).toEqual({ [ROLE_PARAMS.type]: 'custom' })
  })

  it('los nombres de los parámetros son los del diseño', () => {
    expect(ROLE_PARAMS).toEqual({ role: 'role', type: 'type', search: 'q', create: 'new', edit: 'edit', from: 'from' })
  })
})

describe('roleFilters: filtrar en el cliente', () => {
  const names = (type: Parameters<typeof filterRoles>[1], search = '') => filterRoles(ACTIVE_ROLES, type, search).map((role) => role.name)

  it('por tipo', () => {
    expect(names('all')).toHaveLength(5)
    expect(names('system')).toEqual(['Super Administrador', 'Administrador', 'Conserje'])
    expect(names('custom')).toEqual(['Jardinería', 'Bodega'])
  })

  it('por texto en el nombre o la descripción, sin tildes ni mayúsculas', () => {
    expect(names('all', 'JARDINERIA')).toEqual(['Jardinería'])
    expect(names('all', 'portería')).toEqual(['Conserje'])
    expect(names('all', 'porteria')).toEqual(['Conserje'])
    expect(names('all', 'bodega')).toEqual(['Bodega'])
    expect(names('all', 'zzz')).toEqual([])
  })

  it('combina tipo y texto', () => {
    expect(names('system', 'bodega')).toEqual([])
    expect(names('custom', 'bodega')).toEqual(['Bodega'])
  })

  it('un rol sin descripción se busca solo por nombre', () => {
    const roles = [{ name: 'Visitas', description: null, isSystem: false }]
    expect(filterRoles(roles, 'all', 'null')).toEqual([])
    expect(filterRoles(roles, 'all', 'visit')).toHaveLength(1)
  })
})

describe('roleFilters: conteos', () => {
  it('cuenta de sistema y personalizados; los eliminados llegan aparte', () => {
    expect(countRoles(ACTIVE_ROLES, 1)).toEqual({ all: 5, system: 3, custom: 2, deleted: 1 })
    expect(countRoles(ACTIVE_ROLES, undefined).deleted).toBeUndefined()
  })
})
