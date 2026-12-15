import type { OnboardingStepId } from '@/helpers/onboarding'
import type { User } from '@/types/index'

/** Lo que el asistente le da a la pantalla de cada paso. */
export interface OnboardingStepScreenProps {
  user: User
  onNext: () => void
  /** `null` en el primer paso. */
  onBack: (() => void) | null
  /** Avanza sin haber completado el paso ("Ahora no"). */
  onSkip: () => void
  goToStep: (id: OnboardingStepId) => void
}
