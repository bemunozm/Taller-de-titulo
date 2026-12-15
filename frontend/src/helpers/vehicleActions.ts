export interface VehicleActionPermissions {
  canUpdate: boolean
  canDelete: boolean
  canViewAll: boolean
}

export interface VehicleActionAvailability {
  edit: boolean
  toggle: boolean
  remove: boolean
}

/**
 * Qué acciones se ofrecen en el pie del panel. Salen de los permisos reales (`vehicles.update`,
 * `vehicles.delete`, `condominium.view-all`), no del nombre del rol. Reactivar y borrar un vehículo
 * inactivo son de quien ve todo el condominio: el servidor responde 403 al resto, así que no se ofrecen.
 */
export function getVehicleActions(
  vehicle: { active?: boolean | null },
  permissions: VehicleActionPermissions,
): VehicleActionAvailability {
  const inactive = vehicle.active === false
  return {
    edit: permissions.canUpdate,
    toggle: permissions.canUpdate && (!inactive || permissions.canViewAll),
    remove: permissions.canDelete && (!inactive || permissions.canViewAll),
  }
}
