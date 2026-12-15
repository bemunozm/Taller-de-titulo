import { describe, expect, it } from 'vitest'
import { hasActiveUserFilters, readUserFilters, readUserSearch, toUserListParams, userFilterChanges } from './userFilters'

const ROLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

describe('filtros de usuarios en la URL', () => {
  it('lee estado y rol válidos', () => {
    expect(readUserFilters(new URLSearchParams(`status=pending&role=${ROLE}`))).toEqual({ status: 'pending', role: ROLE })
  })

  it('un valor desconocido vuelve al inicial y nunca llega al servidor', () => {
    expect(readUserFilters(new URLSearchParams('status=hackeado&role=no-uuid'))).toEqual({ status: 'all', role: null })
  })

  it('la búsqueda se recorta al máximo del servidor', () => {
    expect(readUserSearch(new URLSearchParams(`q=${'a'.repeat(150)}`))).toHaveLength(100)
  })

  it('los valores por defecto se quitan de la URL', () => {
    expect(userFilterChanges({ status: 'all', role: null })).toEqual({ status: null, role: null })
    expect(userFilterChanges({ status: 'disabled', role: ROLE })).toEqual({ status: 'disabled', role: ROLE })
  })

  it('la consulta no lleva parámetros vacíos', () => {
    expect(toUserListParams({ status: 'all', role: null }, '  ')).toEqual({})
    expect(toUserListParams({ status: 'active', role: ROLE }, ' rojas ')).toEqual({ search: 'rojas', status: 'active', role: ROLE })
    expect(hasActiveUserFilters({ status: 'all', role: null }, '')).toBe(false)
    expect(hasActiveUserFilters({ status: 'all', role: null }, 'x')).toBe(true)
  })
})
