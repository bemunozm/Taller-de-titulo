import { Link } from 'react-router-dom'
import { PlusIcon, TruckIcon } from '@heroicons/react/24/outline'
import type { HomeSection, VehicleRow } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HOME_SECONDARY_LINK } from './homeStyles'
import { HomeEmpty } from './HomeEmpty'
import { HomeSkeleton, SectionState } from './HomeStates'
import { VehicleRows } from './VehicleRows'

interface VehiclesCardProps {
  section: HomeSection<VehicleRow[]> | undefined
  loading: boolean
  onRetry: () => void
  now: Date
  canOpenVehicles: boolean
  canCreateVehicle: boolean
}

/** "Tus vehículos": cada patente con su último movimiento (dentro o fuera). */
export function VehiclesCard({ section, loading, onRetry, now, canOpenVehicles, canCreateVehicle }: VehiclesCardProps) {
  const link: HomeCardLink | null = canOpenVehicles ? { to: '/vehicles', label: 'Ver vehículos' } : null
  return (
    <HomeCard id="vehicles" title="Tus vehículos" link={link}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={2} label="Cargando tus vehículos" />}
      >
        {(vehicles) =>
          vehicles.length === 0 ? (
            <HomeEmpty
              icon={TruckIcon}
              title="Aún no registras un vehículo"
              description="Con la patente registrada, el portón se abre solo cuando llegas."
              action={
                canCreateVehicle ? (
                  <Link to="/vehicles?new=1" className={HOME_SECONDARY_LINK}>
                    <PlusIcon aria-hidden="true" className="size-[18px]" />
                    Agregar vehículo
                  </Link>
                ) : null
              }
            />
          ) : (
            <VehicleRows vehicles={vehicles} now={now} />
          )
        }
      </SectionState>
    </HomeCard>
  )
}
