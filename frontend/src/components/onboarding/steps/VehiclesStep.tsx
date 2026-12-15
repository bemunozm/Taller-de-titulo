import { PlusIcon } from '@heroicons/react/16/solid'
import { TruckIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getVehicles } from '@/api/VehicleAPI'
import { InlineConfirm } from '@/components/onboarding/InlineConfirm'
import { EmptyState, ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { StepList, StepRow } from '@/components/onboarding/StepRow'
import { VehicleFormSheet, type VehicleFormTarget } from '@/components/vehicles/VehicleFormSheet'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { Vehicle } from '@/types/index'

const CREATE_TARGET: VehicleFormTarget = { mode: 'create' }

function describeVehicle(vehicle: Vehicle): string {
  return [vehicle.brand, vehicle.model, vehicle.color].filter((part): part is string => typeof part === 'string' && part.trim() !== '').join(' · ')
}

export function VehiclesStep({ onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const [target, setTarget] = useState<VehicleFormTarget | null>(null)
  // El vehículo que se acaba de registrar: se confirma en el lugar (sin aviso flotante) y su fila se resalta.
  const [justAddedId, setJustAddedId] = useState<string | null>(null)
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: getVehicles })
  const list = vehicles.data ?? []
  const hasVehicles = list.length > 0

  // Otra acción (abrir el formulario de nuevo) borra la confirmación anterior.
  const openForm = () => {
    setJustAddedId(null)
    setTarget(CREATE_TARGET)
  }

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
        <InlineConfirm message={justAddedId ? 'Vehículo registrado' : null} className="-mb-3" />
        {vehicles.isLoading ? (
          <ListSkeleton label="Cargando tus vehículos" />
        ) : vehicles.isError ? (
          <LoadError message="No pudimos cargar tus vehículos." onRetry={() => void vehicles.refetch()} />
        ) : hasVehicles ? (
          <div className="flex flex-col gap-3">
            <StepList label="Tus vehículos">
              {list.map((vehicle) => {
                const detail = describeVehicle(vehicle)
                const added = vehicle.id === justAddedId
                return (
                  <StepRow
                    key={vehicle.id}
                    leading={<LicensePlate plate={vehicle.plate} />}
                    title={<span className="block truncate">{detail || 'Sin más datos'}</span>}
                    detail={added ? 'Recién agregado' : undefined}
                    highlighted={added}
                  />
                )
              })}
            </StepList>
            <button type="button" onClick={openForm} className={`${SECONDARY_BUTTON} self-start`}>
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
        successFeedback="none"
        onClose={() => setTarget(null)}
        onSaved={(vehicle) => {
          setTarget(null)
          setJustAddedId(vehicle.id)
        }}
      />
    </>
  )
}
