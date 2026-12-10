import { PlusIcon } from '@heroicons/react/16/solid'
import { QrCodeIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getVisits } from '@/api/VisitAPI'
import { InlineConfirm } from '@/components/onboarding/InlineConfirm'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { StepList, StepRow } from '@/components/onboarding/StepRow'
import { VisitFormSheet } from '@/components/visits/VisitFormSheet'
import type { VisitFormTarget } from '@/components/visits/visitFormModel'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

const CREATE_TARGET: VisitFormTarget = { mode: 'create' }

const HOW_IT_WORKS = [
  'Creas la visita con el nombre de la persona y el día en que llega.',
  'Le compartes su pase, por ejemplo por WhatsApp.',
  'En la entrada muestra el código QR y el acceso queda registrado.',
] as const

export function VisitsStep({ onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const [target, setTarget] = useState<VisitFormTarget | null>(null)
  const [createdNow, setCreatedNow] = useState(false)
  const visits = useQuery({ queryKey: ['visits'], queryFn: getVisits })
  const count = visits.data?.length ?? 0
  const hasVisits = createdNow || count > 0

  const openForm = () => setTarget(CREATE_TARGET)

  const confirmation = createdNow
    ? 'Tu primera visita quedó creada'
    : count > 0
      ? count === 1
        ? 'Ya tienes 1 visita creada'
        : `Ya tienes ${count} visitas creadas`
      : null

  return (
    <>
      <StepScaffold
        icon={QrCodeIcon}
        title="Invita a tus visitas"
        lead="Cada visita lleva un pase con código QR. Así quien llega solo muestra su código en la entrada, sin que tengas que abrirle tú."
        primary={hasVisits ? { label: 'Continuar', onClick: onNext } : { label: 'Crear mi primera visita', shortLabel: 'Crear visita', onClick: openForm }}
        onBack={onBack}
        onSkip={hasVisits ? null : onSkip}
      >
        <StepList as="ol" label="Cómo funciona">
          {HOW_IT_WORKS.map((text, position) => (
            <StepRow
              key={text}
              leading={
                <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-selected text-[13px] font-semibold text-accent">
                  {position + 1}
                </span>
              }
              title={
                <span className="font-normal">
                  <span className="sr-only">Paso {position + 1}: </span>
                  {text}
                </span>
              }
            />
          ))}
        </StepList>

        {hasVisits ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <InlineConfirm message={confirmation} />
              <p className="text-sm text-fg-muted">
                {createdNow ? 'Encuentras su pase en “Visitas”, listo para compartir.' : 'Puedes crear las que necesites desde “Visitas”.'}
              </p>
            </div>
            <button type="button" onClick={openForm} className={`${SECONDARY_BUTTON} self-start`}>
              <PlusIcon aria-hidden="true" className="size-4" />
              Crear otra visita
            </button>
          </div>
        ) : null}
      </StepScaffold>

      <VisitFormSheet
        target={target}
        successFeedback="none"
        onClose={() => setTarget(null)}
        onSaved={() => {
          setTarget(null)
          setCreatedNow(true)
        }}
      />
    </>
  )
}
