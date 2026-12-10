import { HandRaisedIcon, QrCodeIcon, SparklesIcon, TruckIcon } from '@heroicons/react/24/outline'
import type { ComponentType, SVGProps } from 'react'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { StepList, StepRow } from '@/components/onboarding/StepRow'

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
      <StepList label="Lo que podrás hacer con Vigilia">
        {FEATURES.map(({ icon, title, detail }) => (
          <StepRow key={title} icon={icon} title={title} detail={detail} />
        ))}
      </StepList>
    </StepScaffold>
  )
}
