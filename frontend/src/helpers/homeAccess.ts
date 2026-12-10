import type { AccessRequirement } from '@/helpers/accessRequirement'
import { ADMIN_DASHBOARD_PERMISSION, CAMERA_PERMISSIONS } from '@/helpers/homePath'
import { ADMIN_ROLES, TRACEABILITY_ACCESS } from '@/navigation/navItems'

/**
 * Quién puede abrir cada destino de Inicio: el mismo requisito que la ruta en `router.tsx`, para que
 * Inicio nunca ofrezca un enlace que termine en "sin permiso".
 */
export const HOME_ACCESS = {
  cameras: { anyPermission: CAMERA_PERMISSIONS },
  visits: { permission: 'visits.read' },
  vehicles: { permission: 'vehicles.read' },
  traceability: TRACEABILITY_ACCESS,
  metrics: { permission: ADMIN_DASHBOARD_PERMISSION, anyRole: ADMIN_ROLES },
  audit: { permission: 'audit.read' },
  users: { allPermissions: ['users.read', 'users.update'] },
  units: { permission: 'units.read' },
  families: { permission: 'families.read' },
} as const satisfies Record<string, AccessRequirement>
