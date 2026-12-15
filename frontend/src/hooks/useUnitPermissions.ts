import { usePermissions } from '@/hooks/usePermissions'

export interface UnitPermissions {
  /** `units.read`: listado, detalle e historial. */
  canRead: boolean
  /** `units.create`: `POST /units` y `POST /units/bulk`. */
  canCreate: boolean
  /** `units.update`: editar, desactivar y activar. */
  canUpdate: boolean
  /** `units.delete`: eliminar y restaurar. */
  canDelete: boolean
  /** `units.view-available`: `GET /units/available`. */
  canViewAvailable: boolean
  /**
   * `condominium.view-all` (o super administrador): ve todas las unidades. Sin él (Residente) el
   * servidor solo entrega la propia y esta vista de administración no se abre.
   */
  canViewAll: boolean
  isSuperAdmin: boolean
}

/** Permisos de unidades del usuario actual: los mismos que valida el servidor, sin mirar nombres de rol. */
export function useUnitPermissions(): UnitPermissions {
  const { hasPermission, isSuperAdmin } = usePermissions()

  return {
    canRead: hasPermission('units.read'),
    canCreate: hasPermission('units.create'),
    canUpdate: hasPermission('units.update'),
    canDelete: hasPermission('units.delete'),
    canViewAvailable: hasPermission('units.view-available'),
    canViewAll: isSuperAdmin || hasPermission('condominium.view-all'),
    isSuperAdmin,
  }
}
