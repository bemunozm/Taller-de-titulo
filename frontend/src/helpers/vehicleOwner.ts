export interface VehicleOwnerSource {
  owner?: { id: string; name: string } | null
  household?: string | null
  accessLevel?: string | null
}

export interface VehicleOwnerOptions {
  /** Quien mira la lista (solo se usa para decir "Tú" a quien no ve todo el condominio). */
  viewerId?: string | null
  /** Ve todo el condominio: nombres reales y la casa de cada propietario. */
  canViewAll: boolean
}

export interface VehicleOwnerText {
  name: string
  /** Casa, o "A tu nombre" / "De tu casa" para quien no ve todo el condominio; puede ser "". */
  detail: string
  hasOwner: boolean
  isViewer: boolean
}

/** Propietario de un vehículo como lo muestran la lista y el panel. */
export function describeVehicleOwner(vehicle: VehicleOwnerSource, options: VehicleOwnerOptions): VehicleOwnerText {
  const { owner } = vehicle
  if (!owner) {
    const detail =
      vehicle.accessLevel === 'visitante'
        ? 'Vehículo de visita'
        : vehicle.accessLevel === 'servicio'
          ? 'Vehículo de servicio'
          : ''
    return { name: 'Sin propietario', detail, hasOwner: false, isViewer: false }
  }

  if (options.canViewAll) {
    return { name: owner.name, detail: vehicle.household ?? '', hasOwner: true, isViewer: false }
  }

  const isViewer = options.viewerId != null && owner.id === options.viewerId
  return {
    name: isViewer ? 'Tú' : owner.name,
    detail: isViewer ? 'A tu nombre' : 'De tu casa',
    hasOwner: true,
    isViewer,
  }
}
