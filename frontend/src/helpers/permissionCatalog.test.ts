import { describe, expect, it } from 'vitest'
import type { Permission } from '@/types/index'
import {
  areaCoverage,
  collectPermissions,
  groupPermissions,
  KNOWN_PERMISSION_NAMES,
  matchesPermissionSearch,
  isPlatformPermission,
  offerablePermissionIds,
  permissionLabelByName,
  PERMISSION_AREAS,
  pickHint,
  toPermissionItem,
} from './permissionCatalog'

/**
 * Los 87 permisos que siembra el backend (`default-permissions.constant.ts`). Si el backend agrega uno,
 * este test no falla por él (cae en "Técnico"); si el catálogo pierde uno de esta lista, sí.
 */
const BACKEND_PERMISSION_NAMES = [
  'access.manual-open',
  'auth.manage-service-tokens',
  'platform.manage-organizations',
  'platform.manage-hubs',
  'condominium.view-all',
  'users.create',
  'users.read',
  'users.update',
  'users.delete',
  'users.profile',
  'users.update-profile',
  'users.change-password',
  'roles.create',
  'roles.read',
  'roles.update',
  'roles.delete',
  'roles.assign-permissions',
  'permissions.create',
  'permissions.read',
  'permissions.update',
  'permissions.delete',
  'families.create',
  'families.read',
  'families.update',
  'families.delete',
  'families.add-member',
  'families.remove-member',
  'units.create',
  'units.read',
  'units.update',
  'units.delete',
  'units.view-stats',
  'units.view-available',
  'units.search',
  'vehicles.create',
  'vehicles.read',
  'vehicles.update',
  'vehicles.delete',
  'visits.create',
  'visits.read',
  'visits.update',
  'visits.delete',
  'visits.approve',
  'visits.reject',
  'visits.check-in',
  'visits.check-out',
  'visits.validate-qr',
  'cameras.create',
  'cameras.read',
  'cameras.update',
  'cameras.delete',
  'cameras.enable-ia',
  'cameras.view-stream',
  'streams.read',
  'streams.create',
  'streams.delete',
  'detections.create',
  'detections.read',
  'detections.update',
  'detections.delete',
  'detections.approve',
  'detections.list-pending',
  'detections.check-status',
  'anomalies.resolve',
  'notifications.read',
  'notifications.create',
  'notifications.mark-read',
  'notifications.delete',
  'digital-concierge.access',
  'digital-concierge.manage',
  'digital-concierge.virtual-access',
  'tokens.create',
  'tokens.read',
  'tokens.update',
  'tokens.delete',
  'tokens.cleanup',
  'workers.read',
  'workers.manage',
  'mediamtx.read',
  'mediamtx.update',
  'admin.dashboard',
  'admin.reports',
  'admin.settings',
  'admin.logs',
  'audit.read',
  'logs.read',
  'privacy.manage',
]

function permission(name: string, description = ''): Permission {
  const [module, action] = name.split('.')
  return { id: `id-${name}`, name, description, module, action }
}

const ALL = BACKEND_PERMISSION_NAMES.map((name) => permission(name, 'Descripción del servidor'))

describe('permissionCatalog: cobertura de los permisos del backend', () => {
  it('la lista del backend tiene 87 permisos distintos', () => {
    expect(BACKEND_PERMISSION_NAMES).toHaveLength(87)
    expect(new Set(BACKEND_PERMISSION_NAMES).size).toBe(87)
  })

  it('todos los permisos conocidos tienen una frase propia y un área', () => {
    const missing = BACKEND_PERMISSION_NAMES.filter((name) => !toPermissionItem(permission(name)).known)
    expect(missing).toEqual([])
  })

  it('el catálogo no guarda permisos que el backend ya no tiene', () => {
    const extra = KNOWN_PERMISSION_NAMES.filter((name) => !BACKEND_PERMISSION_NAMES.includes(name))
    expect(extra).toEqual([])
  })

  it('ninguna frase queda vacía ni igual al nombre técnico, y no se repiten dentro de un área', () => {
    for (const group of groupPermissions(ALL)) {
      const labels = group.items.map((item) => item.label)
      expect(new Set(labels).size).toBe(labels.length)
      for (const item of group.items) {
        expect(item.label.trim()).not.toBe('')
        expect(item.label).not.toBe(item.name)
        expect(item.label).not.toMatch(/\.|-/)
      }
    }
  })

  it('reparte los 87 sin perder ninguno en las ocho áreas del diseño', () => {
    const groups = groupPermissions(ALL)
    expect(groups.map((group) => group.area.label)).toEqual([
      'Portón y accesos',
      'Visitas',
      'Vehículos',
      'Cámaras',
      'Personas y hogares',
      'Registros',
      'Administración',
      'Técnico',
    ])
    expect(groups.flatMap((group) => group.items)).toHaveLength(87)
    expect(Object.fromEntries(groups.map((group) => [group.area.id, group.items.length]))).toEqual({
      gate: 12,
      visits: 9,
      vehicles: 4,
      cameras: 9,
      people: 21,
      records: 7,
      admin: 8,
      technical: 17,
    })
  })

  it('usa las frases llanas del diseño', () => {
    expect(toPermissionItem(permission('access.manual-open')).label).toBe('Abrir el portón o la puerta a mano')
    expect(toPermissionItem(permission('visits.check-in')).label).toBe('Registrar la entrada de una visita')
  })
})

describe('permissionCatalog: permisos desconocidos', () => {
  const unknown = permission('invoices.export', 'Exportar las facturas del mes')

  it('un permiso nuevo del backend cae en Técnico con su descripción', () => {
    const item = toPermissionItem(unknown)
    expect(item).toMatchObject({ areaId: 'technical', label: 'Exportar las facturas del mes', known: false, hint: null })
  })

  it('sin descripción se muestra su nombre, nunca queda vacío', () => {
    expect(toPermissionItem(permission('invoices.export', '  ')).label).toBe('invoices.export')
  })

  it('no desaparece al agrupar y va después de los conocidos del área', () => {
    const groups = groupPermissions([unknown, permission('logs.read'), permission('mediamtx.read')])
    const technical = groups.find((group) => group.area.id === 'technical')
    expect(technical?.items.map((item) => item.name)).toEqual(['logs.read', 'mediamtx.read', 'invoices.export'])
  })
})

describe('permissionCatalog: permisos de plataforma', () => {
  it('se ofrecen todos, o sin los de plataforma para armar un rol personalizado', () => {
    const count = (offerableOnly: boolean) =>
      groupPermissions(ALL, { offerableOnly }).reduce((total, group) => total + group.items.length, 0)
    expect(count(false)).toBe(87)
    expect(count(true)).toBe(85)
  })

  it('offerablePermissionIds descarta platform.*', () => {
    const ids = offerablePermissionIds([permission('platform.manage-hubs'), permission('visits.read')])
    expect(ids).toEqual(['id-visits.read'])
  })

  it('es de plataforma con el mismo criterio del servidor: módulo platform o nombre platform.*, sin importar mayúsculas ni espacios', () => {
    const make = (name: string, module: string): Permission => ({ id: `id-${name}`, name, description: '', module, action: 'x' })
    expect(isPlatformPermission(make('platform.manage-hubs', 'platform'))).toBe(true)
    // Nombre con prefijo aunque el módulo sea otro.
    expect(isPlatformPermission(make('platform.manage-hubs', 'hubs'))).toBe(true)
    // Módulo de plataforma aunque el nombre no tenga el prefijo.
    expect(isPlatformPermission(make('hubs.manage', 'platform'))).toBe(true)
    expect(isPlatformPermission(make('hubs.manage', ' Platform '))).toBe(true)
    expect(isPlatformPermission(make('Platform.manage-hubs', 'hubs'))).toBe(true)
    expect(isPlatformPermission(make(' platform.manage-hubs', 'hubs'))).toBe(true)
    // Lo que se parece pero no lo es.
    expect(isPlatformPermission(make('visits.read', 'visits'))).toBe(false)
    expect(isPlatformPermission(make('platforms.read', 'platforms'))).toBe(false)
    expect(isPlatformPermission({ name: 'visits.read' })).toBe(false)
  })

  it('el selector oculta los de plataforma también cuando solo el módulo o las mayúsculas los delatan', () => {
    const tricky: Permission[] = [
      { id: 'a', name: 'hubs.manage', description: '', module: 'platform', action: 'manage' },
      { id: 'b', name: 'Platform.extra', description: '', module: 'extra', action: 'x' },
      permission('visits.read'),
    ]
    const offered = groupPermissions(tricky, { offerableOnly: true }).flatMap((group) => group.items.map((item) => item.id))
    expect(offered).toEqual(['id-visits.read'])
    expect(offerablePermissionIds(tricky)).toEqual(['id-visits.read'])
  })

  it('permissionLabelByName da la frase llana y, si no la conoce, el nombre tal cual', () => {
    expect(permissionLabelByName('visits.check-in')).toBe('Registrar la entrada de una visita')
    expect(permissionLabelByName('invoices.export')).toBe('invoices.export')
  })
})

describe('permissionCatalog: descripción del servidor como pista', () => {
  it('no repite la frase ni una descripción corta', () => {
    expect(pickHint('Ver las visitas', 'Ver las visitas')).toBeNull()
    expect(pickHint('Ver las personas del condominio', 'Ver usuarios')).toBeNull()
    expect(pickHint('Ver las personas del condominio', '')).toBeNull()
  })

  it('la muestra cuando explica algo más', () => {
    expect(pickHint('Crear llaves de acceso para equipos', 'Generar API keys de servicio para credenciales de máquina')).toBe(
      'Generar API keys de servicio para credenciales de máquina',
    )
  })
})

describe('permissionCatalog: cobertura por área y búsqueda', () => {
  it('cuenta los permisos que tiene el rol en cada área', () => {
    const groups = groupPermissions(ALL)
    const held = new Set(['id-visits.read', 'id-visits.create', 'id-access.manual-open'])
    const coverage = areaCoverage(groups, held)
    expect(coverage.find((area) => area.areaId === 'visits')).toEqual({ areaId: 'visits', held: 2, total: 9 })
    expect(coverage.find((area) => area.areaId === 'gate')).toEqual({ areaId: 'gate', held: 1, total: 12 })
    expect(coverage.find((area) => area.areaId === 'cameras')).toEqual({ areaId: 'cameras', held: 0, total: 9 })
    expect(coverage).toHaveLength(PERMISSION_AREAS.length)
  })

  it('collectPermissions junta los permisos de varios roles sin repetir', () => {
    const merged = collectPermissions([
      { permissions: [permission('visits.read'), permission('visits.create')] },
      { permissions: [permission('visits.read')] },
      { permissions: undefined },
    ])
    expect(merged.map((item) => item.name)).toEqual(['visits.read', 'visits.create'])
  })

  it('la búsqueda ignora tildes y mayúsculas y mira la frase y la pista', () => {
    const item = toPermissionItem(permission('visits.validate-qr', 'Validar código QR de visita en la entrada'))
    expect(matchesPermissionSearch(item, 'CODIGO')).toBe(true)
    expect(matchesPermissionSearch(item, 'entrada')).toBe(true)
    expect(matchesPermissionSearch(item, 'portón')).toBe(false)
    expect(matchesPermissionSearch(item, '   ')).toBe(true)
  })
})
