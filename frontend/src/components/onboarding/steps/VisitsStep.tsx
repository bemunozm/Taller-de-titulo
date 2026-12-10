import { CalendarDaysIcon, PaperAirplaneIcon, PlusCircleIcon, QrCodeIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getVisits } from '@/api/VisitAPI'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import { SuccessNote } from '@/components/onboarding/OnboardingParts'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { VisitFormSheet } from '@/components/visits/VisitFormSheet'
import type { VisitFormTarget } from '@/components/visits/visitFormModel'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

const CREATE_TARGET: VisitFormTarget = { mode: 'create' }

const HOW_IT_WORKS = [
  { icon: CalendarDaysIcon, text: 'Creas la visita con el nombre de la persona y el día en que llega.' },
  { icon: PaperAirplaneIcon, text: 'Le compartes su pase, por ejemplo por WhatsApp.' },
  { icon: QrCodeIcon, text: 'En la entrada muestra el código QR y el acceso queda registrado.' },
] as const

export function VisitsStep({ onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const [target, setTarget] = useState<VisitFormTarget | null>(null)
  const [createdNow, setCreatedNow] = useState(false)
  const visits = useQuery({ queryKey: ['visits'], queryFn: getVisits })
  const count = visits.data?.length ?? 0
  const hasVisits = createdNow || count > 0

  const openForm = () => setTarget(CREATE_TARGET)

  return (
    <>
      <StepScaffold
        icon={QrCodeIcon}
        title="Invita a tus visitas"
        lead="Cada visita lleva un pase con código QR. Así quien llega solo muestra su código en la entrada, sin que tengas que abrirle tú."
        primary={hasVisits ? { label: 'Continuar', onClick: onNext } : { label: 'Crear mi primera visita', onClick: openForm }}
        onBack={onBack}
        onSkip={hasVisits ? null : onSkip}
      >
        <ol aria-label="Cómo funciona" className="flex flex-col gap-3">
          {HOW_IT_WORKS.map(({ icon: StepIcon, text }, position) => (
            <li key={text} className="flex items-start gap-4 rounded-2xl border border-border bg-surface p-4">
              <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
                <StepIcon className="size-5" />
              </span>
              <p className="pt-0.5 text-sm leading-snug text-fg">
                <span className="sr-only">Paso {position + 1}: </span>
                {text}
              </p>
            </li>
          ))}
        </ol>

        {createdNow ? (
          <SuccessNote title="Tu primera visita quedó creada">
            Encuentras su pase en “Visitas”, listo para compartir.
          </SuccessNote>
        ) : count > 0 ? (
          <SuccessNote title={count === 1 ? 'Ya tienes 1 visita creada' : `Ya tienes ${count} visitas creadas`}>
            Puedes crear las que necesites desde “Visitas”.
          </SuccessNote>
        ) : null}

        {hasVisits ? (
          <button type="button" onClick={openForm} className={`${SECONDARY_BUTTON} self-start`}>
            <PlusCircleIcon aria-hidden="true" className="size-4" />
            Crear otra visita
          </button>
        ) : null}
      </StepScaffold>

      <VisitFormSheet
        target={target}
        onClose={() => setTarget(null)}
        onSaved={() => {
          setTarget(null)
          setCreatedNow(true)
        }}
      />
    </>
  )
}
