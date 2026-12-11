import { describe, expect, it } from 'vitest'
import { safeReturnPath } from './safeReturnPath'

describe('safeReturnPath', () => {
  it('acepta una ruta interna con su búsqueda y su ancla', () => {
    expect(safeReturnPath('/visits')).toBe('/visits')
    expect(safeReturnPath('/settings/users?view=face&page=2#lista')).toBe('/settings/users?view=face&page=2#lista')
  })

  it('rechaza todo lo que no es un string o está vacío', () => {
    expect(safeReturnPath(undefined)).toBeNull()
    expect(safeReturnPath(null)).toBeNull()
    expect(safeReturnPath(42)).toBeNull()
    expect(safeReturnPath('')).toBeNull()
  })

  it('rechaza destinos externos y trucos para escapar del sitio', () => {
    for (const candidate of [
      'https://evil.example/phish',
      '//evil.example',
      '///evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      'visits',
      '/%0d%0aSet-Cookie:x=1'.replace('%0d%0a', '\r\n'),
      `/${'a'.repeat(3000)}`,
    ]) {
      expect(safeReturnPath(candidate)).toBeNull()
    }
  })

  it('no vuelve a la propia pantalla de la política, a las de autenticación ni a la raíz', () => {
    expect(safeReturnPath('/policy-update')).toBeNull()
    expect(safeReturnPath('/policy-update/x?y=1')).toBeNull()
    expect(safeReturnPath('/auth/login')).toBeNull()
    expect(safeReturnPath('/')).toBeNull()
    expect(safeReturnPath('/policy-updates')).toBe('/policy-updates')
  })
})
