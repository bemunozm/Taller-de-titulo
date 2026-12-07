import { usePermissions } from '@/hooks/usePermissions'

export interface CameraPermissions {
  /** `cameras.create` */
  canCreate: boolean
  /** `cameras.update`: editar, activar o desactivar, zonas, línea de paso y ver el estado. */
  canUpdate: boolean
  /** `cameras.delete` */
  canDelete: boolean
  /** `cameras.enable-ia`: encender o apagar Patentes y Guardián y cambiar la configuración de patentes. */
  canEnableIa: boolean
  /** Ve cámaras de todos los condominios (super administrador). */
  isSuperAdmin: boolean
  /** Los permisos del usuario todavía se están cargando. */
  isLoading: boolean
}

/** Permisos de cámaras del usuario actual: los mismos que valida el servidor, sin mirar nombres de rol. */
export function useCameraPermissions(): CameraPermissions {
  const { hasPermission, isSuperAdmin, isLoading } = usePermissions()

  return {
    canCreate: hasPermission('cameras.create'),
    canUpdate: hasPermission('cameras.update'),
    canDelete: hasPermission('cameras.delete'),
    canEnableIa: hasPermission('cameras.enable-ia'),
    isSuperAdmin,
    isLoading,
  }
}
