import { ArrowTopRightOnSquareIcon, ShieldCheckIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { acceptPrivacyPolicy } from '@/api/AuthAPI'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { PrivacySummaryList } from '@/components/privacy/PrivacySummaryList'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { POLICY_CHANGED_MESSAGE } from '@/hooks/useAcceptPrivacyPolicy'
import { currentPrivacyVersion, hasAcceptedCurrentPrivacy } from '@/helpers/onboarding'
import {
  PRIVACY_POLICY_EFFECTIVE_DATE_LABEL,
  PRIVACY_POLICY_ROUTE,
  PRIVACY_POLICY_VERSION,
} from '@/helpers/privacyPolicy'
import type { User } from '@/types/index'

/** Fecha corta y legible en español de Chile ("9 de diciembre de 2026"). */
function formatAcceptedDate(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Santiago' }).format(date)
}

export function PrivacyStep({ user, onNext, onBack }: OnboardingStepScreenProps) {
  const queryClient = useQueryClient()
  const checkboxId = useId()
  const alreadyAccepted = hasAcceptedCurrentPrivacy(user)
  // Se acepta la versión que el servidor da por vigente (`GET /auth/user`), no una copia de esta aplicación.
  const version = currentPrivacyVersion(user)
  const [checked, setChecked] = useState(alreadyAccepted)
  // Si la política vigente cambia mientras la persona está aquí (se relee la sesión), el visto bueno ya no vale.
  const [seenVersion, setSeenVersion] = useState(version)
  if (seenVersion !== version) {
    setSeenVersion(version)
    setChecked(false)
  }
  const acceptedOn = alreadyAccepted ? formatAcceptedDate(user.privacyPolicyAcceptedAt) : null

  const accept = useMutation({
    mutationFn: () => acceptPrivacyPolicy(version),
    onSuccess: () => {
      // El asistente lee la aceptación de la sesión: se actualiza ya y se confirma en segundo plano.
      queryClient.setQueryData<User | undefined>(['user'], (current) =>
        current ? { ...current, privacyPolicyAcceptedVersion: version, privacyPolicyAcceptedAt: new Date().toISOString() } : current,
      )
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      onNext()
    },
    onError: (error) => {
      if (getApiErrorStatus(error) === 400) {
        // La versión ya no es la vigente: se relee la sesión (trae la nueva) y se vuelve a pedir el visto bueno.
        setChecked(false)
        void queryClient.invalidateQueries({ queryKey: ['user'] })
      }
    },
  })

  const advance = () => {
    if (!checked || accept.isPending) return
    if (alreadyAccepted) {
      onNext()
      return
    }
    accept.mutate()
  }

  return (
    <StepScaffold
      icon={ShieldCheckIcon}
      title="Tu privacidad"
      lead="Antes de seguir, esto es lo que hacemos con tus datos. Es un resumen: la política completa está disponible."
      primary={{ label: 'Aceptar y continuar', onClick: advance, disabled: !checked, pending: accept.isPending, pendingLabel: 'Registrando…' }}
      onBack={onBack}
      footerTop={
        <div className="flex flex-col gap-1">
          <label htmlFor={checkboxId} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              id={checkboxId}
              type="checkbox"
              checked={checked}
              disabled={alreadyAccepted || accept.isPending}
              onChange={(event) => setChecked(event.target.checked)}
              className="size-5 shrink-0 accent-(--color-brand)"
            />
            <span className="text-[15px] leading-snug font-medium text-fg">He leído y acepto la política de privacidad</span>
          </label>
          {acceptedOn ? <p className="pl-8 text-xs text-fg-muted">Ya la aceptaste el {acceptedOn}.</p> : null}
        </div>
      }
    >
      <PrivacySummaryList />

      <a
        href={PRIVACY_POLICY_ROUTE}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Leer la política completa
        <ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4" />
        <span className="sr-only">(se abre en una pestaña nueva)</span>
      </a>
      <p className="-mt-3 text-xs text-fg-muted">
        {version === PRIVACY_POLICY_VERSION
          ? `Versión ${version}, vigente desde el ${PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}.`
          : `Versión ${version}.`}
      </p>

      {accept.isError ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {getApiErrorStatus(accept.error) === 400 ? POLICY_CHANGED_MESSAGE : accept.error.message}
        </p>
      ) : null}
    </StepScaffold>
  )
}
