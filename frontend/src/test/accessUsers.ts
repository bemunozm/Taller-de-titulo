import type { AccessUser } from '@/helpers/accessRequirement'

/** Usuario mínimo para probar permisos: un rol con los permisos dados. */
export function accessUser(roleName: string, permissions: ReadonlyArray<string>): AccessUser {
  return { roles: [{ name: roleName, permissions: permissions.map((name) => ({ name })) }] }
}

export const ADMIN_PERMISSIONS = [
  'admin.dashboard',
  'access.manual-open',
  'cameras.read',
  'visits.read',
  'vehicles.read',
  'visits.validate-qr',
  'detections.read',
  'families.read',
]

export const CONCIERGE_PERMISSIONS = [
  'condominium.view-all',
  'cameras.read',
  'access.manual-open',
  'visits.read',
  'visits.validate-qr',
  'detections.read',
  'families.read',
]
