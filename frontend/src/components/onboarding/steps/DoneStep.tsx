import { CheckCircleIcon, ClockIcon, MinusCircleIcon, RocketLaunchIcon } from '@heroicons/react/24/outline'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { completeOnboarding } from '@/api/AuthAPI'
import { getVehicles } from '@/api/VehicleAPI'
import { getVisits } from '@/api/VisitAPI'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import { ListSkeleton } from '@/components/onboarding/OnboardingParts'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { RESIDENT_DASHBOARD_PATH } from '@/helpers/homePath'
import { clearOnboardingStep } from '@/helpers/onboarding'
import { buildOnboardingSummary } from '@/helpers/onboardingSummary'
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

  const loading = vehicles.isLoading || visits.isLoading || household.isLoading || device.notifications === undefined
  const rows = buildOnboardingSummary({
    user,
    vehicleCount: vehicles.data?.length,
    visitCount: visits.data?.length,
    household: household.isError ? undefined : household.data,
    device,
  })
  const pending = rows.filter((row) => !row.done)

  return (
    <StepScaffold
      icon={RocketLaunchIcon}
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
        <ul aria-label="Resumen de tu configuración" className="flex flex-col divide-y divide-hairline overflow-hidden rounded-2xl border border-border bg-surface">
          {rows.map((row) => {
            const StatusIcon = row.unavailable ? MinusCircleIcon : row.done ? CheckCircleIcon : ClockIcon
            return (
              <li key={row.id} className="flex items-start gap-3.5 p-4">
                <span aria-hidden="true" className={clsx('mt-0.5 flex size-6 shrink-0 items-center justify-center', row.unavailable ? 'text-fg-muted' : row.done ? 'text-success' : 'text-warning')}>
                  <StatusIcon className="size-6" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="text-[15px] font-semibold text-fg">
                    {row.label}
                    <span className="sr-only">{row.unavailable ? ' (no disponible)' : row.done ? ' (listo)' : ' (pendiente)'}</span>
                  </p>
                  <p className="text-sm leading-snug text-fg-muted">{row.detail}</p>
                </div>
                {!row.done && row.fixStep ? (
                  <button
                    type="button"
                    onClick={() => goToStep(row.fixStep as NonNullable<typeof row.fixStep>)}
                    aria-label={`Completar: ${row.label}`}
                    className="min-h-11 shrink-0 rounded-lg px-2 text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Completar
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}

      {finish.isError ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {finish.error.message}
        </p>
      ) : null}
    </StepScaffold>
  )
}
