import { describe, expect, it } from 'vitest'
import { accessUser, ADMIN_PERMISSIONS, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { isNavItemActive, visibleNavItems } from './navItems'

const ids = (items: ReadonlyArray<{ id: string }>) => items.map((item) => item.id)

describe('visibleNavItems', () => {
  it('sin sesión no hay entradas', () => {
    expect(visibleNavItems(null)).toEqual([])
    expect(visibleNavItems(undefined)).toEqual([])
  })

  it('administrador: Inicio apunta al panel y ve todas las secciones de gestión', () => {
    const items = visibleNavItems(accessUser('Administrador', ADMIN_PERMISSIONS))

    expect(items[0]).toMatchObject({ id: 'home', label: 'Inicio', to: '/dashboard' })
    expect(ids(items)).toEqual([
      'home',
      'cameras',
      'visits',
      'vehicles',
      'qr',
      'traceability',
      'families',
      'metrics',
      'settings',
    ])
    expect(items.find((item) => item.id === 'settings')?.to).toBe('/settings')
  })

  it('conserje: el inicio es Cámaras (sin repetirla), sin métricas ni configuración', () => {
    const items = visibleNavItems(accessUser('Conserje', CONCIERGE_PERMISSIONS))

    expect(items[0]).toMatchObject({ id: 'home', label: 'Cámaras', to: '/cameras' })
    expect(items.filter((item) => item.to === '/cameras')).toHaveLength(1)
    expect(ids(items)).toEqual(['home', 'visits', 'qr', 'traceability', 'families'])
  })

  it('residente: Inicio a /resident y solo lo que sus permisos habilitan', () => {
    const items = visibleNavItems(accessUser('Residente', ['visits.read', 'vehicles.read']))

    expect(items[0]).toMatchObject({ label: 'Inicio', to: '/resident' })
    expect(ids(items)).toEqual(['home', 'visits', 'vehicles'])
  })

  it('residente del seed (con familia y permisos de cámaras): Inicio a /resident y Cámaras como entrada aparte', () => {
    const resident = {
      ...accessUser('Residente', ['cameras.read', 'cameras.view-stream', 'streams.read', 'visits.read', 'vehicles.read']),
    }
    const items = visibleNavItems(resident)

    expect(items[0]).toMatchObject({ id: 'home', label: 'Inicio', to: '/resident' })
    expect(ids(items)).toEqual(['home', 'cameras', 'visits', 'vehicles'])
  })

  it('Trazabilidad y Familias exigen permiso Y rol, como su ProtectedRoute', () => {
    expect(ids(visibleNavItems(accessUser('Residente', ['visits.read', 'detections.read', 'families.read'])))).toEqual([
      'home',
      'visits',
    ])
    expect(ids(visibleNavItems(accessUser('Conserje', ['visits.read', 'detections.read'])))).toEqual([
      'home',
      'visits',
      'traceability',
    ])
  })

  it('Métricas exige admin.dashboard y rol administrador', () => {
    expect(ids(visibleNavItems(accessUser('Desarrollador', ['admin.dashboard'])))).toEqual(['home', 'settings'])
    expect(ids(visibleNavItems(accessUser('Administrador', ['admin.dashboard'])))).toEqual(['home', 'metrics', 'settings'])
  })

  it('Configuración entra por permisos de administración, no por rol', () => {
    for (const permission of ['cameras.update', 'users.update', 'roles.read', 'audit.read', 'logs.read', 'admin.dashboard']) {
      expect(ids(visibleNavItems(accessUser('Rol cualquiera', [permission])))).toContain('settings')
    }
    expect(visibleNavItems(accessUser('Administrador', ['admin.dashboard'])).find((item) => item.id === 'settings')).toMatchObject({
      label: 'Configuración',
      to: '/settings',
    })
  })

  it('Conserje, Seguridad y Residente no ven Configuración aunque lean unidades, familias o cámaras', () => {
    const reading = ['cameras.read', 'cameras.view-stream', 'families.read', 'units.read', 'detections.read', 'users.read']
    for (const role of ['Conserje', 'Seguridad', 'Residente']) {
      expect(ids(visibleNavItems(accessUser(role, reading)))).not.toContain('settings')
    }
  })

  it('marca Trazabilidad, Familias y Métricas como secundarias', () => {
    const secondary = visibleNavItems(accessUser('Administrador', ADMIN_PERMISSIONS))
      .filter((item) => item.placement === 'secondary')
      .map((item) => item.id)
    expect(secondary).toEqual(['traceability', 'families', 'metrics'])
  })
})

describe('isNavItemActive', () => {
  it('coincide por ruta exacta o por sección, no por prefijo de texto', () => {
    expect(isNavItemActive('/settings', '/settings')).toBe(true)
    expect(isNavItemActive('/settings', '/settings/users')).toBe(true)
    expect(isNavItemActive('/visits', '/visits-archive')).toBe(false)
    expect(isNavItemActive('/cameras', '/more')).toBe(false)
  })
})

describe('isNavItemActive con entradas vecinas', () => {
  const entries = ['/settings', '/settings/families']

  it('con dos entradas que coinciden gana solo la de la ruta más larga', () => {
    expect(isNavItemActive('/settings/families', '/settings/families', entries)).toBe(true)
    expect(isNavItemActive('/settings', '/settings/families', entries)).toBe(false)
    expect(isNavItemActive('/settings/families', '/settings/families/abc', entries)).toBe(true)
    expect(isNavItemActive('/settings', '/settings/families/abc', entries)).toBe(false)
  })

  it('una ruta sin entrada más específica sigue activando su sección', () => {
    expect(isNavItemActive('/settings', '/settings/users', entries)).toBe(true)
    expect(isNavItemActive('/settings/families', '/settings/users', entries)).toBe(false)
    expect(isNavItemActive('/settings', '/settings', entries)).toBe(true)
  })

  it('un prefijo de texto no cuenta como sección más específica', () => {
    expect(isNavItemActive('/settings', '/settings/families-old', entries)).toBe(true)
  })
})
