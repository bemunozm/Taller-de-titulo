import type { ComponentType } from 'react'
import type { OnboardingStepId } from '@/helpers/onboarding'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { DeviceStep } from '@/components/onboarding/steps/DeviceStep'
import { DoneStep } from '@/components/onboarding/steps/DoneStep'
import { FaceStep } from '@/components/onboarding/steps/FaceStep'
import { HouseholdStep } from '@/components/onboarding/steps/HouseholdStep'
import { PrivacyStep } from '@/components/onboarding/steps/PrivacyStep'
import { ProfileStep } from '@/components/onboarding/steps/ProfileStep'
import { VehiclesStep } from '@/components/onboarding/steps/VehiclesStep'
import { VisitsStep } from '@/components/onboarding/steps/VisitsStep'
import { WelcomeStep } from '@/components/onboarding/steps/WelcomeStep'

/**
 * Pantalla de cada paso. El orden y las propiedades de los pasos viven en `ONBOARDING_STEPS`
 * (`helpers/onboarding.ts`); al sumar un id nuevo allí, `Record` obliga a registrar aquí su pantalla.
 */
export const ONBOARDING_SCREENS: Record<OnboardingStepId, ComponentType<OnboardingStepScreenProps>> = {
  welcome: WelcomeStep,
  profile: ProfileStep,
  privacy: PrivacyStep,
  device: DeviceStep,
  face: FaceStep,
  vehicles: VehiclesStep,
  household: HouseholdStep,
  visits: VisitsStep,
  done: DoneStep,
}
