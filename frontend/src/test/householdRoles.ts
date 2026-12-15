import type { User } from '@/types/index'

export type HouseholdRoleKey = 'admin' | 'desarrollador' | 'conserje' | 'seguridad' | 'residente' | 'superadmin'

interface RolePreset {
  roleName: string
  permissions: ReadonlyArray<string>
  isSuperAdmin?: boolean
}

const UNITS_ALL = ['units.read', 'units.create', 'units.update', 'units.delete', 'units.view-stats', 'units.view-available', 'units.search']
const FAMILIES_ALL = ['families.read', 'families.create', 'families.update', 'families.delete', 'families.add-member', 'families.remove-member']

/** Los permisos reales de cada rol sobre unidades y familias (default-roles.constant.ts del backend). */
const PRESETS: Record<HouseholdRoleKey, RolePreset> = {
  admin: { roleName: 'Administrador', permissions: [...UNITS_ALL, ...FAMILIES_ALL, 'condominium.view-all', 'users.update', 'users.read'] },
  desarrollador: {
    roleName: 'Desarrollador',
    permissions: [...UNITS_ALL, 'families.read', 'families.create', 'families.update', 'condominium.view-all', 'users.update', 'users.read'],
  },
  conserje: {
    roleName: 'Conserje',
    permissions: ['families.read', 'units.read', 'units.search', 'units.view-available', 'condominium.view-all', 'users.read'],
  },
  seguridad: { roleName: 'Seguridad', permissions: ['families.read', 'units.read', 'units.search', 'condominium.view-all', 'users.read'] },
  residente: { roleName: 'Residente', permissions: ['families.read', 'units.read'] },
  superadmin: {
    roleName: 'Super Administrador',
    permissions: [...UNITS_ALL, ...FAMILIES_ALL, 'condominium.view-all', 'users.update', 'users.read'],
    isSuperAdmin: true,
  },
}

export function householdUser(key: HouseholdRoleKey): User {
  const preset = PRESETS[key]
  return {
    id: '11111111-1111-4111-8111-111111111111',
    rut: '11.111.111-1',
    name: 'Benjamín Muñoz',
    email: 'benjamin@example.com',
    phone: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    roles: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: preset.roleName,
        permissions: preset.permissions.map((name) => ({ id: name, name })),
      },
    ],
  } as unknown as User
}

/** Lo que devuelve `usePermissions` para un rol; se usa dentro de `vi.mock('@/hooks/usePermissions', ...)`. */
export function householdPermissionsFor(key: HouseholdRoleKey) {
  const preset = PRESETS[key]
  const granted = new Set(preset.permissions)
  return {
    user: householdUser(key),
    isLoading: false,
    isSuperAdmin: preset.isSuperAdmin === true,
    userPermissions: [...granted],
    hasPermission: (permission: string) => granted.has(permission),
    hasAnyPermission: (...permissions: string[]) => permissions.some((permission) => granted.has(permission)),
    hasAllPermissions: (...permissions: string[]) => permissions.every((permission) => granted.has(permission)),
    hasRole: (role: string) => preset.roleName === role,
    hasAnyRole: (...roles: string[]) => roles.includes(preset.roleName),
  }
}
