import { useCallback, useEffect, useMemo, useState } from 'react'
import { OnboardingFrame } from '@/components/onboarding/OnboardingFrame'
import { ONBOARDING_SCREENS } from '@/components/onboarding/onboardingSteps'
import {
  PRIVACY_STEP_ID,
  buildOnboardingSteps,
  hasAcceptedCurrentPrivacy,
  indexOfStep,
  loadOnboardingStep,
  resolveInitialStepIndex,
  saveOnboardingStep,
  type OnboardingStepId,
} from '@/helpers/onboarding'
import { belongsToHousehold } from '@/helpers/belongsToHousehold'
import { useBiometricState } from '@/hooks/useBiometrics'
import type { User } from '@/types/index'

interface OnboardingWizardProps {
  user: User
}

/**
 * Asistente por pasos. Retoma donde la persona quedó: el paso se guarda en el navegador por usuario y se
 * corrige con lo que el servidor sabe (sin política aceptada nunca pasa del paso de privacidad).
 *
 * La lista de pasos se deriva del estado del registro del rostro: con la función apagada, una cuenta no elegible,
 * o mientras el estado carga o falla, son los 8 de siempre; con ella ofrecida se suma "Reconocimiento en el
 * acceso" tras "Instalar y avisos". La posición se guarda por id (no por índice) para que sumar el paso al
 * cargar el estado no mueva a la persona de paso.
 */
export function OnboardingWizard({ user }: OnboardingWizardProps) {
  const privacyAccepted = hasAcceptedCurrentPrivacy(user)
  const biometrics = useBiometricState()
  // Se invita a registrar el rostro solo a quien pertenece a una familia (o ya empezó): `buildOnboardingSteps`.
  const inviteFace = belongsToHousehold(user)
  const steps = useMemo(() => buildOnboardingSteps(biometrics.data, inviteFace), [biometrics.data, inviteFace])
  const [stored] = useState(() => loadOnboardingStep(user.id))
  const [chosenId, setChosenId] = useState<OnboardingStepId | null>(null)

  // Si quedó guardado el paso del rostro hay que saber si todavía se ofrece antes de decidir dónde retomar.
  const resolvingFace = stored === 'face' && privacyAccepted && chosenId === null && biometrics.isPending

  const lastIndex = steps.length - 1
  const privacyIndex = steps.findIndex((candidate) => candidate.id === PRIVACY_STEP_ID)
  const wantedIndex = chosenId !== null ? indexOfStep(steps, chosenId) : resolveInitialStepIndex({ steps, stored, privacyAccepted })
  // Sin la política aceptada el paso de privacidad es la última parada, aunque se pida otro.
  const index = Math.max(0, !privacyAccepted && privacyIndex >= 0 ? Math.min(wantedIndex, privacyIndex) : wantedIndex)
  const step = steps[index] ?? steps[0]
  const stepId = step.id

  // Quedó guardado el paso del rostro y ya no se ofrece (el estado falló o la función está apagada): se sigue en el
  // siguiente paso válido, pero el guardado se conserva hasta que la persona avance por su cuenta.
  const keepStoredFace = stored === 'face' && chosenId === null && !steps.some((candidate) => candidate.id === 'face')

  useEffect(() => {
    if (resolvingFace || keepStoredFace) return
    saveOnboardingStep(user.id, stepId)
  }, [user.id, stepId, resolvingFace, keepStoredFace])

  const next = useCallback(() => setChosenId(steps[Math.min(index + 1, lastIndex)].id), [steps, index, lastIndex])
  const back = useCallback(() => setChosenId(steps[Math.max(index - 1, 0)].id), [steps, index])
  const goToStep = useCallback((id: OnboardingStepId) => {
    if (indexOfStep(steps, id) >= 0) setChosenId(id)
  }, [steps])

  if (resolvingFace) {
    return (
      <div role="status" className="fixed inset-0 flex items-center justify-center bg-bg text-sm text-fg-muted">
        Retomando donde quedaste…
      </div>
    )
  }

  const Screen = ONBOARDING_SCREENS[stepId]

  return (
    <OnboardingFrame stepIndex={index} stepCount={steps.length} stepTitle={step.title} steps={steps}>
      <Screen key={stepId} user={user} onNext={next} onBack={index > 0 ? back : null} onSkip={next} goToStep={goToStep} />
    </OnboardingFrame>
  )
}
