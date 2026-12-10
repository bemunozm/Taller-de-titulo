import { HandRaisedIcon, QrCodeIcon, SparklesIcon, TruckIcon } from '@heroicons/react/24/outline'
import type { ComponentType, SVGProps } from 'react'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const FEATURES: ReadonlyArray<{ icon: Icon; title: string; detail: string }> = [
  {
    icon: TruckIcon,
    title: 'El portón lee tu patente',
    detail: 'Registras tu vehículo y, cuando está autorizado, el portón se abre al leer su patente.',
  },
  {
    icon: QrCodeIcon,
    title: 'Visitas con código QR',
    detail: 'Invitas a quien quieras y le llega un pase con código QR para mostrar en la entrada.',
  },
  {
    icon: SparklesIcon,
    title: 'Un conserje digital',
    detail: 'Una asistente atiende a quien llega y te avisa para que decidas tú.',
  },
]

export function WelcomeStep({ user, onNext }: OnboardingStepScreenProps) {
  const firstName = user.name.trim().split(/\s+/)[0] ?? ''

  return (
    <StepScaffold
      icon={HandRaisedIcon}
      title={firstName ? `Te damos la bienvenida, ${firstName}` : 'Te damos la bienvenida'}
      lead="Vamos a dejar tu cuenta lista en pocos minutos. Si prefieres, puedes saltarte algunos pasos y completarlos después."
      primary={{ label: 'Comenzar', onClick: onNext }}
      onBack={null}
    >
      <ul className="flex flex-col gap-3" aria-label="Lo que podrás hacer con Vigilia">
        {FEATURES.map(({ icon: FeatureIcon, title, detail }) => (
          <li key={title} className="flex items-start gap-4 rounded-2xl border border-border bg-surface p-4">
            <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
              <FeatureIcon className="size-5" />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="text-[15px] font-semibold text-fg">{title}</p>
              <p className="text-sm leading-snug text-fg-muted">{detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </StepScaffold>
  )
}
