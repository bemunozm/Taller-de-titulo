import { CheckBadgeIcon, CheckIcon, ClockIcon, MinusIcon } from '@heroicons/react/24/outline'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { completeOnboarding } from '@/api/AuthAPI'
import { getVehicles } from '@/api/VehicleAPI'
import { getVisits } from '@/api/VisitAPI'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import { ListSkeleton } from '@/components/onboarding/OnboardingParts'
import { StepList, StepRow } from '@/components/onboarding/StepRow'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { belongsToHousehold } from '@/helpers/belongsToHousehold'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { RESIDENT_DASHBOARD_PATH } from '@/helpers/homePath'
import { clearOnboardingStep } from '@/helpers/onboarding'
import { buildOnboardingSummary } from '@/helpers/onboardingSummary'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useDeviceSignals } from '@/hooks/useDeviceSignals'
import { useMyHousehold } from '@/hooks/useMyHousehold'
import type { User } from '@/types/index'

export function DoneStep({ user, onBack, goToStep }: OnboardingStepScreenProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: getVehicles })
  const visits = useQuery({ queryKey: ['visits'], queryFn: getVisits })
  const household = useMyHousehold()
  // Instalada y avisos se leen del navegador en vivo, no de lo que la persona hizo en el paso.
  const device = useDeviceSignals()
  // El registro del rostro solo cuenta si se ofrece: sin estado (carga o error) no hay fila.
  const face = useBiometricState()

  const finish = useMutation({
    mutationFn: completeOnboarding,
    onSuccess: () => {
      clearOnboardingStep(user.id)
      // El resto de la app decide el destino con este dato: se actualiza antes de salir para no rebotar.
      queryClient.setQueryData<User | undefined>(['user'], (current) =>
        current ? { ...current, onboardingCompletedAt: new Date().toISOString() } : current,
      )
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      navigate(RESIDENT_DASHBOARD_PATH, { replace: true })
    },
    onError: (error) => {
      // 409: la política aceptada no consta o ya no es la vigente en el servidor. Se relee la sesión (trae la
      // versión vigente) y se vuelve a ese paso con un aviso.
      if (getApiErrorStatus(error) === 409) {
        toast.error(error.message)
        void queryClient.invalidateQueries({ queryKey: ['user'] })
        goToStep('privacy')
      }
    },
  })

  const loading = vehicles.isLoading || visits.isLoading || household.isLoading || face.isLoading || device.notifications === undefined
  const rows = buildOnboardingSummary({
    user,
    vehicleCount: vehicles.data?.length,
    visitCount: visits.data?.length,
    household: household.isError ? undefined : household.data,
    device,
    face: face.data,
    inviteFace: belongsToHousehold(user),
  })
  const pending = rows.filter((row) => !row.done)

  return (
    <StepScaffold
      icon={CheckBadgeIcon}
      title={pending.length === 0 ? 'Todo listo' : 'Casi listo'}
      lead={
        pending.length === 0
          ? 'Dejaste tu cuenta configurada. Ya puedes usar Vigilia.'
          : 'Lo que falta puedes completarlo cuando quieras: te lo recordaremos en tu panel.'
      }
      primary={{ label: 'Ir a mi panel', onClick: () => finish.mutate(), pending: finish.isPending, pendingLabel: 'Entrando…' }}
      onBack={onBack}
    >
      {loading ? (
        <ListSkeleton label="Revisando tu configuración" rows={6} />
      ) : (
        <StepList label="Resumen de tu configuración">
          {rows.map((row) => {
            const StatusIcon = row.unavailable ? MinusIcon : row.done ? CheckIcon : ClockIcon
            return (
              <StepRow
                key={row.id}
                leading={
                  <span
                    aria-hidden="true"
                    className={clsx(
                      'flex size-9 shrink-0 items-center justify-center rounded-full',
                      row.unavailable ? 'bg-surface-2 text-fg-muted' : row.done ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning',
                    )}
                  >
                    <StatusIcon className="size-[18px]" />
                  </span>
                }
                title={
                  <>
                    {row.label}
                    <span className="sr-only">{row.unavailable ? ' (no disponible)' : row.done ? ' (listo)' : ' (pendiente)'}</span>
                  </>
                }
                detail={row.detail}
                trailing={
                  !row.done && row.fixStep ? (
                    <button
                      type="button"
                      onClick={() => goToStep(row.fixStep as NonNullable<typeof row.fixStep>)}
                      aria-label={`Completar: ${row.label}`}
                      className={clsx(SECONDARY_BUTTON, 'px-3.5')}
                    >
                      Completar
                    </button>
                  ) : undefined
                }
              />
            )
          })}
        </StepList>
      )}

      {finish.isError ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {finish.error.message}
        </p>
      ) : null}
    </StepScaffold>
  )
}
