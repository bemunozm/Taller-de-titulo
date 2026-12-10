import { LicensePlate } from '@/components/visits/LicensePlate'
import { describeVehicleMovement } from '@/helpers/residentHome'
import type { VehicleRow } from '@/types/home'

interface VehicleRowsProps {
  vehicles: ReadonlyArray<VehicleRow>
  now: Date
}

/** Las patentes de la casa, cada una con su último movimiento (dentro o fuera). */
export function VehicleRows({ vehicles, now }: VehicleRowsProps) {
  return (
    <ul className="flex flex-col divide-y divide-hairline">
      {vehicles.map((vehicle) => (
        <li key={vehicle.id} className="flex items-center gap-3.5 py-3.5 first:pt-1 last:pb-0">
          <LicensePlate plate={vehicle.plate} className="shrink-0" />
          <div className="min-w-0">
            <p className="truncate text-base leading-snug font-semibold text-fg">{vehicle.label ?? vehicle.plate}</p>
            <p className="text-sm text-fg-muted">{describeVehicleMovement(vehicle, now)}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}
