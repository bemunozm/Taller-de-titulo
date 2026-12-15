import { usePermissions } from '@/hooks/usePermissions'

export interface FamilyPermissions {
  /** `families.read` */
  canRead: boolean
  /** `families.create` */
  canCreate: boolean
  /** `families.update`: editar, mover de unidad, activar, desactivar y el conserje digital. */
  canUpdate: boolean
  /** `families.delete`: eliminar y restaurar. */
  canDelete: boolean
  /** `families.add-member` */
  canAddMember: boolean
  /** `families.remove-member` */
  canRemoveMember: boolean
  /** `units.view-available`: ofrecer las unidades libres en el formulario. */
  canViewAvailableUnits: boolean
  /** `units.read` con alcance sobre todo el condominio: se puede abrir la unidad de la familia. */
  canOpenUnits: boolean
  /** `users.update`: los candidatos a miembro traen correo y RUT y se buscan por ellos. */
  canSeeContacts: boolean
  /** `condominium.view-all` (o super administrador). Sin él (Residente) solo se ve la propia familia. */
  canViewAll: boolean
  isSuperAdmin: boolean
}

/** Permisos de familias del usuario actual: los mismos que valida el servidor, sin mirar nombres de rol. */
export function useFamilyPermissions(): FamilyPermissions {
  const { hasPermission, isSuperAdmin } = usePermissions()
  const canViewAll = isSuperAdmin || hasPermission('condominium.view-all')

  return {
    canRead: hasPermission('families.read'),
    canCreate: hasPermission('families.create'),
    canUpdate: hasPermission('families.update'),
    canDelete: hasPermission('families.delete'),
    canAddMember: hasPermission('families.add-member'),
    canRemoveMember: hasPermission('families.remove-member'),
    canViewAvailableUnits: hasPermission('units.view-available'),
    canOpenUnits: canViewAll && hasPermission('units.read'),
    canSeeContacts: hasPermission('users.update'),
    canViewAll,
    isSuperAdmin,
  }
}
