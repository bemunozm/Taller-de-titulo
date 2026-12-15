import { usePermissions } from '@/hooks/usePermissions'

export interface VisitPermissions {
  /** `visits.create` */
  canCreate: boolean
  /** `visits.update`: editar y cancelar. */
  canUpdate: boolean
  /** `visits.delete` */
  canDelete: boolean
  /** `visits.check-in` */
  canCheckIn: boolean
  /** `visits.check-out` */
  canCheckOut: boolean
}

/** Permisos de visitas del usuario actual: los mismos que valida el servidor, sin filtro extra por rol. */
export function useVisitPermissions(): VisitPermissions {
  const { hasPermission } = usePermissions()

  return {
    canCreate: hasPermission('visits.create'),
    canUpdate: hasPermission('visits.update'),
    canDelete: hasPermission('visits.delete'),
    canCheckIn: hasPermission('visits.check-in'),
    canCheckOut: hasPermission('visits.check-out'),
  }
}
