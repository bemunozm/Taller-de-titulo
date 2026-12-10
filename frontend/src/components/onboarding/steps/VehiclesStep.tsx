import { PlusIcon } from '@heroicons/react/16/solid'
import { TruckIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getVehicles } from '@/api/VehicleAPI'
import { EmptyState, ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { VehicleFormSheet, type VehicleFormTarget } from '@/components/vehicles/VehicleFormSheet'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { TEXT_BUTTON } from '@/components/visits/visitButtonStyles'
import type { Vehicle } from '@/types/index'

const CREATE_TARGET: VehicleFormTarget = { mode: 'create' }

function describeVehicle(vehicle: Vehicle): string {
  return [vehicle.brand, vehicle.model, vehicle.color].filter((part): part is string => typeof part === 'string' && part.trim() !== '').join(' · ')
}

export function VehiclesStep({ onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const [target, setTarget] = useState<VehicleFormTarget | null>(null)
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: getVehicles })
  const list = vehicles.data ?? []
  const hasVehicles = list.length > 0

  const openForm = () => setTarget(CREATE_TARGET)

  return (
    <>
      <StepScaffold
        icon={TruckIcon}
        title="Registra tus vehículos"
        lead="Con la patente registrada y el vehículo autorizado, el portón se abre al leerla cuando llegas. Puedes agregar más vehículos cuando quieras."
        primary={hasVehicles ? { label: 'Continuar', onClick: onNext } : { label: 'Registrar un vehículo', onClick: openForm, disabled: vehicles.isLoading || vehicles.isError }}
        onBack={onBack}
        onSkip={hasVehicles ? null : onSkip}
      >
        {vehicles.isLoading ? (
          <ListSkeleton label="Cargando tus vehículos" />
        ) : vehicles.isError ? (
          <LoadError message="No pudimos cargar tus vehículos." onRetry={() => void vehicles.refetch()} />
        ) : hasVehicles ? (
          <div className="flex flex-col gap-3">
            <ul aria-label="Tus vehículos" className="flex flex-col gap-2.5">
              {list.map((vehicle) => {
                const detail = describeVehicle(vehicle)
                return (
                  <li key={vehicle.id} className="flex items-center gap-4 rounded-2xl border border-border bg-surface p-4">
                    <LicensePlate plate={vehicle.plate} />
                    <span className="min-w-0 flex-1 truncate text-sm text-fg-muted" title={detail}>
                      {detail || 'Sin más datos'}
                    </span>
                  </li>
                )
              })}
            </ul>
            <button type="button" onClick={openForm} className={`${TEXT_BUTTON} self-start`}>
              <PlusIcon aria-hidden="true" className="size-4" />
              Agregar otro vehículo
            </button>
          </div>
        ) : (
          <EmptyState icon={TruckIcon} title="Todavía no registras ningún vehículo">
            Escribe la patente y el portón sabrá que es tuyo. Si hoy no tienes a mano los datos, puedes hacerlo después.
          </EmptyState>
        )}
      </StepScaffold>

      <VehicleFormSheet
        target={target}
        onClose={() => setTarget(null)}
        onSaved={() => {
          setTarget(null)
        }}
      />
    </>
  )
}
