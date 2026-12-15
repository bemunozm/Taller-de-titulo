import type { User } from '@/types/index'
import { OWNER_ID } from './vehicleFixtures'

export type VehicleRoleKey = 'admin' | 'conserje' | 'seguridad' | 'residente'

interface RolePreset {
  roleName: string
  permissions: ReadonlyArray<string>
}

/** Los permisos reales de cada rol sobre vehículos (default-roles.constant.ts del backend). */
const PRESETS: Record<VehicleRoleKey, RolePreset> = {
  admin: {
    roleName: 'Administrador',
    permissions: ['vehicles.read', 'vehicles.create', 'vehicles.update', 'vehicles.delete', 'condominium.view-all', 'detections.read', 'users.read', 'visits.create'],
  },
  conserje: {
    roleName: 'Conserje',
    permissions: ['vehicles.read', 'vehicles.create', 'vehicles.update', 'condominium.view-all', 'detections.read', 'users.read'],
  },
  seguridad: {
    roleName: 'Seguridad',
    permissions: ['vehicles.read', 'condominium.view-all', 'detections.read', 'users.read'],
  },
  residente: {
    roleName: 'Residente',
    permissions: ['vehicles.read', 'vehicles.create', 'vehicles.update', 'vehicles.delete', 'detections.read', 'visits.create'],
  },
}

export function userFor(key: VehicleRoleKey): User {
  const preset = PRESETS[key]
  return {
    id: OWNER_ID,
    rut: '11.111.111-1',
    name: 'Camila Rojas',
    email: 'camila@example.com',
    phone: '+56911111111',
    emailVerified: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    family: { id: '55555555-5555-4555-8555-555555555555', name: 'Casa 14', active: true, createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-01T00:00:00Z') },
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
export function permissionsFor(key: VehicleRoleKey) {
  const user = userFor(key)
  const granted = new Set(PRESETS[key].permissions)
  return {
    user,
    isLoading: false,
    isSuperAdmin: false,
    hasPermission: (permission: string) => granted.has(permission),
  }
}
