import { meetsAccessRequirement } from '@/helpers/accessRequirement'
import { TRACEABILITY_ACCESS } from '@/navigation/navItems'
import { usePermissions } from '@/hooks/usePermissions'

export interface VehiclePermissions {
  /** `vehicles.create` */
  canCreate: boolean
  /** `vehicles.update`: editar y desactivar. */
  canUpdate: boolean
  /** `vehicles.delete` */
  canDelete: boolean
  /**
   * `condominium.view-all` (o super-admin): ve todo el condominio. Sin él solo
   * se ven los vehículos de la propia casa y no se puede reactivar, subir el
   * acceso, cambiar la patente ni quitar el propietario.
   */
  canViewAll: boolean
  /** Puede abrir Trazabilidad: el mismo requisito que su ruta. */
  canTrace: boolean
}

/** Permisos de vehículos del usuario actual: los mismos que valida el servidor, sin mirar nombres de rol. */
export function useVehiclePermissions(): VehiclePermissions {
  const { hasPermission, isSuperAdmin, user } = usePermissions()

  return {
    canCreate: hasPermission('vehicles.create'),
    canUpdate: hasPermission('vehicles.update'),
    canDelete: hasPermission('vehicles.delete'),
    canViewAll: isSuperAdmin || hasPermission('condominium.view-all'),
    canTrace: meetsAccessRequirement(user, TRACEABILITY_ACCESS),
  }
}
