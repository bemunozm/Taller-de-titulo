import { useCallback, useEffect, useState } from 'react'
import { OnboardingFrame } from '@/components/onboarding/OnboardingFrame'
import { ONBOARDING_SCREENS } from '@/components/onboarding/onboardingSteps'
import {
  ONBOARDING_STEPS,
  PRIVACY_STEP_ID,
  hasAcceptedCurrentPrivacy,
  loadOnboardingStep,
  resolveInitialStepIndex,
  saveOnboardingStep,
  type OnboardingStepId,
} from '@/helpers/onboarding'
import type { User } from '@/types/index'

interface OnboardingWizardProps {
  user: User
}

const LAST_INDEX = ONBOARDING_STEPS.length - 1
const PRIVACY_INDEX = ONBOARDING_STEPS.findIndex((step) => step.id === PRIVACY_STEP_ID)

/**
 * Asistente por pasos. Retoma donde la persona quedó: el paso se guarda en el navegador por usuario y se
 * corrige con lo que el servidor sabe (sin política aceptada nunca pasa del paso de privacidad).
 */
export function OnboardingWizard({ user }: OnboardingWizardProps) {
  const privacyAccepted = hasAcceptedCurrentPrivacy(user)
  const [rawIndex, setRawIndex] = useState(() =>
    resolveInitialStepIndex({ stored: loadOnboardingStep(user.id), privacyAccepted }),
  )

  // Sin la política aceptada el paso de privacidad es la última parada, aunque el índice pida otra cosa.
  const index = !privacyAccepted && PRIVACY_INDEX >= 0 ? Math.min(rawIndex, PRIVACY_INDEX) : rawIndex
  const step = ONBOARDING_STEPS[index] ?? ONBOARDING_STEPS[0]
  const stepId = step.id

  useEffect(() => {
    saveOnboardingStep(user.id, stepId)
  }, [user.id, stepId])

  const next = useCallback(() => setRawIndex((current) => Math.min(current + 1, LAST_INDEX)), [])
  const back = useCallback(() => setRawIndex((current) => Math.max(current - 1, 0)), [])
  const goToStep = useCallback((id: OnboardingStepId) => {
    const target = ONBOARDING_STEPS.findIndex((candidate) => candidate.id === id)
    if (target >= 0) setRawIndex(target)
  }, [])

  const Screen = ONBOARDING_SCREENS[stepId]

  return (
    <OnboardingFrame stepIndex={index} stepCount={ONBOARDING_STEPS.length} stepTitle={step.title} steps={ONBOARDING_STEPS}>
      <Screen key={stepId} user={user} onNext={next} onBack={index > 0 ? back : null} onSkip={next} goToStep={goToStep} />
    </OnboardingFrame>
  )
}
