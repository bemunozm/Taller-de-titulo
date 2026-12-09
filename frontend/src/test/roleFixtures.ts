import type { Permission } from '@/types/index'
import type { DeletedRoleView, RoleView } from '@/types/roles'

export function makePermission(name: string, description = ''): Permission {
  const [module, action] = name.split('.')
  return { id: `perm-${name}`, name, description, module, action }
}

/** Un permiso de cada tipo que importa: áreas distintas, uno de plataforma y uno que el catálogo no conoce. */
export const PERMISSIONS: Permission[] = [
  makePermission('access.manual-open', 'Abrir manualmente el portón o la puerta peatonal'),
  makePermission('visits.read', 'Ver visitas'),
  makePermission('visits.create', 'Crear visitas'),
  makePermission('visits.check-in', 'Registrar entrada de visita'),
  makePermission('vehicles.read', 'Ver vehículos'),
  makePermission('cameras.view-stream', 'Ver transmisión de cámara'),
  makePermission('cameras.read', 'Ver cámaras'),
  makePermission('users.read', 'Ver usuarios'),
  makePermission('users.update', 'Actualizar usuarios'),
  makePermission('roles.read', 'Ver roles'),
  makePermission('logs.read', 'Ver logs de comunicación entre servicios'),
  makePermission('platform.manage-hubs', 'Provisionar y gestionar hubs físicos (citófono)'),
  makePermission('invoices.export', 'Exportar las facturas del mes'),
]

export const PERMISSION_TOTAL = PERMISSIONS.length

const byName = (...names: string[]): Permission[] => PERMISSIONS.filter((permission) => names.includes(permission.name))

export const SUPER_ID = 'a0000000-0000-4000-8000-000000000001'
export const ADMIN_ID = 'a0000000-0000-4000-8000-000000000002'
export const CONCIERGE_ID = 'a0000000-0000-4000-8000-000000000003'
export const GARDEN_ID = 'a0000000-0000-4000-8000-000000000004'
export const STORAGE_ID = 'a0000000-0000-4000-8000-000000000005'
export const GUARD_ID = 'a0000000-0000-4000-8000-000000000006'

export function makeRole(overrides: Partial<RoleView> = {}): RoleView {
  return {
    id: GARDEN_ID,
    name: 'Jardinería',
    description: 'Mantención de áreas verdes. Entra por el acceso de servicio.',
    permissions: byName('access.manual-open', 'visits.read', 'cameras.view-stream'),
    isSystem: false,
    userCount: 0,
    cameraCount: 0,
    cameraTotal: 14,
    deletedAt: null,
    deletedById: null,
    ...overrides,
  }
}

export const SUPER_ROLE = makeRole({
  id: SUPER_ID,
  name: 'Super Administrador',
  description: 'Administra la plataforma completa y todos los condominios.',
  permissions: PERMISSIONS,
  isSystem: true,
  userCount: 1,
  cameraCount: 14,
})

export const ADMIN_ROLE = makeRole({
  id: ADMIN_ID,
  name: 'Administrador',
  description: 'Gestiona un condominio: personas, accesos y configuración.',
  permissions: byName('access.manual-open', 'visits.read', 'visits.create', 'users.read', 'users.update', 'roles.read', 'cameras.view-stream'),
  isSystem: true,
  userCount: 3,
  cameraCount: 14,
})

export const CONCIERGE_ROLE = makeRole({
  id: CONCIERGE_ID,
  name: 'Conserje',
  description: 'Atiende la portería: visitas, vehículos y el portón.',
  permissions: byName('access.manual-open', 'visits.read', 'visits.check-in', 'vehicles.read'),
  isSystem: true,
  userCount: 12,
  cameraCount: 9,
})

/** Personalizado en uso: 3 personas y 2 cámaras. */
export const GARDEN_ROLE = makeRole({ userCount: 3, cameraCount: 2 })

/** Personalizado sin uso: se puede eliminar. */
export const STORAGE_ROLE = makeRole({
  id: STORAGE_ID,
  name: 'Bodega',
  description: 'Recibe pedidos en la bodega.',
  permissions: byName('visits.read'),
})

export const GUARD_ROLE: DeletedRoleView = {
  ...makeRole({ id: GUARD_ID, name: 'Vigilante', description: 'Ronda nocturna.', permissions: byName('cameras.view-stream', 'cameras.read') }),
  deletedAt: '2026-12-02T15:00:00.000Z',
  deletedById: 'u-1',
  deletedBy: { id: 'u-1', name: 'Benjamín Muñoz' },
}

export const ACTIVE_ROLES: RoleView[] = [SUPER_ROLE, ADMIN_ROLE, CONCIERGE_ROLE, GARDEN_ROLE, STORAGE_ROLE]
