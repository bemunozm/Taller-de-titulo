import { beforeEach, describe, expect, it } from 'vitest'
import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { TERMS_VERSION } from '@/legal/legalVersions'
import { makeBiometricState } from '@/test/biometricsFixtures'
import {
  ONBOARDING_STEPS,
  buildOnboardingSteps,
  indexOfStep,
  clearOnboardingStep,
  computeOnboardingReminders,
  currentPrivacyVersion,
  dismissReminder,
  dismissedReminderKey,
  currentTermsVersion,
  hasAcceptedCurrentLegal,
  hasAcceptedCurrentPrivacy,
  hasAcceptedCurrentTerms,
  termsVersionToAccept,
  isReminderDismissed,
  loadOnboardingStep,
  onboardingStorageKey,
  resolveInitialStepIndex,
  saveOnboardingStep,
  type OnboardingStepDefinition,
} from './onboarding'

const indexOf = (id: string) => ONBOARDING_STEPS.findIndex((step) => step.id === id)

describe('ONBOARDING_STEPS', () => {
  it('es una lista declarativa con la privacidad obligatoria y, justo después, instalar y avisos', () => {
    expect(ONBOARDING_STEPS.map((step) => step.id)).toEqual(['welcome', 'profile', 'privacy', 'device', 'vehicles', 'household', 'visits', 'done'])
    expect(ONBOARDING_STEPS.find((step) => step.id === 'privacy')?.optional).toBe(false)
    expect(ONBOARDING_STEPS.filter((step) => step.optional).map((step) => step.id)).toEqual(['profile', 'device', 'vehicles', 'household', 'visits'])
  })
})

describe('hasAcceptedCurrentPrivacy', () => {
  it('sin la versión del servidor cuenta la versión de esta aplicación', () => {
    expect(hasAcceptedCurrentPrivacy({ privacyPolicyAcceptedVersion: PRIVACY_POLICY_VERSION })).toBe(true)
    expect(hasAcceptedCurrentPrivacy({ privacyPolicyAcceptedVersion: '1.0' })).toBe(false)
    expect(hasAcceptedCurrentPrivacy({ privacyPolicyAcceptedVersion: null })).toBe(false)
    expect(hasAcceptedCurrentPrivacy({})).toBe(false)
    expect(hasAcceptedCurrentPrivacy(null)).toBe(false)
  })

  it('con la versión del servidor manda ella: una versión nueva pide aceptar de nuevo', () => {
    expect(hasAcceptedCurrentPrivacy({ privacyPolicyAcceptedVersion: '7.0', currentPrivacyPolicyVersion: '7.0' })).toBe(true)
    expect(hasAcceptedCurrentPrivacy({ privacyPolicyAcceptedVersion: PRIVACY_POLICY_VERSION, currentPrivacyPolicyVersion: '7.0' })).toBe(false)
  })
})

describe('términos de uso', () => {
  it('la versión es la del servidor y solo cae a la de la aplicación si el campo no viene', () => {
    expect(currentTermsVersion({ currentTermsVersion: '2.0' })).toBe('2.0')
    expect(currentTermsVersion({ currentTermsVersion: undefined })).toBe(TERMS_VERSION)
    expect(currentTermsVersion({ currentTermsVersion: '' })).toBe(TERMS_VERSION)
    expect(currentTermsVersion(null)).toBe(TERMS_VERSION)
  })

  it('hasAcceptedCurrentTerms exige la versión vigente de los términos', () => {
    const current = { currentTermsVersion: TERMS_VERSION }
    expect(hasAcceptedCurrentTerms({ ...current, termsAcceptedVersion: TERMS_VERSION })).toBe(true)
    expect(hasAcceptedCurrentTerms({ ...current, termsAcceptedVersion: '0.9' })).toBe(false)
    expect(hasAcceptedCurrentTerms({ ...current, termsAcceptedVersion: null })).toBe(false)
    expect(hasAcceptedCurrentTerms({ termsAcceptedVersion: '1.0', currentTermsVersion: '2.0' })).toBe(false)
    expect(hasAcceptedCurrentTerms(null)).toBe(false)
  })

  it('un backend que no informa los términos (sin currentTermsVersion) no tiene términos que aceptar', () => {
    expect(hasAcceptedCurrentTerms({})).toBe(true)
    expect(hasAcceptedCurrentTerms({ termsAcceptedVersion: null })).toBe(true)
    expect(termsVersionToAccept({})).toBeUndefined()
    expect(termsVersionToAccept({ currentTermsVersion: '' })).toBeUndefined()
    expect(termsVersionToAccept({ currentTermsVersion: '2.0' })).toBe('2.0')
    expect(termsVersionToAccept(null)).toBeUndefined()
  })

  it('hasAcceptedCurrentLegal pide la política Y los términos', () => {
    const both = { privacyPolicyAcceptedVersion: PRIVACY_POLICY_VERSION, termsAcceptedVersion: TERMS_VERSION, currentTermsVersion: TERMS_VERSION }
    expect(hasAcceptedCurrentLegal(both)).toBe(true)
    expect(hasAcceptedCurrentLegal({ ...both, termsAcceptedVersion: null })).toBe(false)
    expect(hasAcceptedCurrentLegal({ ...both, privacyPolicyAcceptedVersion: '5.0' })).toBe(false)
    expect(hasAcceptedCurrentLegal(null)).toBe(false)
  })
})

describe('currentPrivacyVersion', () => {
  it('es la del servidor y solo cae a la de la aplicación si el campo no viene', () => {
    expect(currentPrivacyVersion({ currentPrivacyPolicyVersion: '4.1' })).toBe('4.1')
    expect(currentPrivacyVersion({ currentPrivacyPolicyVersion: undefined })).toBe(PRIVACY_POLICY_VERSION)
    expect(currentPrivacyVersion({ currentPrivacyPolicyVersion: '' })).toBe(PRIVACY_POLICY_VERSION)
    expect(currentPrivacyVersion(null)).toBe(PRIVACY_POLICY_VERSION)
  })
})

describe('resolveInitialStepIndex', () => {
  it('sin nada guardado ni política aceptada empieza por la bienvenida', () => {
    expect(resolveInitialStepIndex({ stored: null, privacyAccepted: false })).toBe(0)
  })

  it('retoma el paso guardado', () => {
    expect(resolveInitialStepIndex({ stored: 'profile', privacyAccepted: false })).toBe(indexOf('profile'))
    expect(resolveInitialStepIndex({ stored: 'household', privacyAccepted: true })).toBe(indexOf('household'))
  })

  it('sin política aceptada nunca pasa del paso de privacidad, aunque el navegador recuerde uno posterior', () => {
    expect(resolveInitialStepIndex({ stored: 'visits', privacyAccepted: false })).toBe(indexOf('privacy'))
  })

  it('con la política aceptada y nada guardado (la app instalada, otro equipo) retoma en instalar y avisos', () => {
    // En iPhone la app instalada es otra ventana con su propio almacenamiento: no hereda el paso guardado en Safari.
    expect(resolveInitialStepIndex({ stored: null, privacyAccepted: true })).toBe(indexOf('device'))
    expect(resolveInitialStepIndex({ stored: null, privacyAccepted: true })).toBe(indexOf('privacy') + 1)
  })

  it('acepta una lista de pasos distinta: un paso nuevo justo después de privacidad se retoma sin tocar la lógica', () => {
    const steps: OnboardingStepDefinition[] = [...ONBOARDING_STEPS]
    steps.splice(indexOf('privacy') + 1, 0, { id: 'welcome', title: 'Reconocimiento', optional: true })
    // Con la política aceptada y sin nada guardado, retoma en el paso insertado.
    expect(resolveInitialStepIndex({ steps, stored: null, privacyAccepted: true })).toBe(indexOf('privacy') + 1)
  })
})

describe('guardado del paso por persona', () => {
  beforeEach(() => window.localStorage.clear())

  it('guarda y lee el paso de cada usuario por separado', () => {
    saveOnboardingStep('u1', 'vehicles')
    saveOnboardingStep('u2', 'privacy')

    expect(loadOnboardingStep('u1')).toBe('vehicles')
    expect(loadOnboardingStep('u2')).toBe('privacy')
    expect(loadOnboardingStep('u3')).toBeNull()
  })

  it('ignora datos corruptos o de un paso que ya no existe', () => {
    window.localStorage.setItem(onboardingStorageKey('u1'), '{no es json')
    expect(loadOnboardingStep('u1')).toBeNull()
    window.localStorage.setItem(onboardingStorageKey('u1'), JSON.stringify({ step: 'paso-viejo' }))
    expect(loadOnboardingStep('u1')).toBeNull()
  })

  it('borra el paso al terminar', () => {
    saveOnboardingStep('u1', 'done')
    clearOnboardingStep('u1')
    expect(loadOnboardingStep('u1')).toBeNull()
  })

  it('si el almacenamiento falla no rompe nada', () => {
    const broken = {
      getItem: () => {
        throw new Error('bloqueado')
      },
      setItem: () => {
        throw new Error('bloqueado')
      },
      removeItem: () => {
        throw new Error('bloqueado')
      },
    } as unknown as Storage
    expect(() => saveOnboardingStep('u1', 'done', broken)).not.toThrow()
    expect(loadOnboardingStep('u1', broken)).toBeNull()
    expect(() => clearOnboardingStep('u1', broken)).not.toThrow()
  })
})

describe('computeOnboardingReminders', () => {
  const base = { vehicleCount: 1, isHouseholdHead: false, householdMemberCount: 3, hasPhone: true }
  const ids = (input: Parameters<typeof computeOnboardingReminders>[0]) => computeOnboardingReminders(input).map((reminder) => reminder.id)

  it('no recuerda nada cuando todo está hecho o aún carga', () => {
    expect(computeOnboardingReminders(base)).toEqual([])
    expect(computeOnboardingReminders({ ...base, vehicleCount: undefined, householdMemberCount: undefined })).toEqual([])
  })

  it('sin vehículos recuerda registrarlos', () => {
    expect(ids({ ...base, vehicleCount: 0 })).toEqual(['vehicles'])
  })

  it('el titular que no invitó a nadie recibe el recordatorio; quien no es titular, no', () => {
    expect(ids({ ...base, isHouseholdHead: true, householdMemberCount: 1 })).toEqual(['household'])
    expect(ids({ ...base, isHouseholdHead: false, householdMemberCount: 1 })).toEqual([])
    expect(ids({ ...base, isHouseholdHead: true, householdMemberCount: 2 })).toEqual([])
  })

  it('deja de recordar "Invita a tu familia" si ya hay una solicitud pendiente de aprobar', () => {
    expect(ids({ ...base, isHouseholdHead: true, householdMemberCount: 1, pendingInvitations: 1 })).toEqual([])
  })

  it('el titular sin permiso de invitar no recibe el recordatorio de invitar', () => {
    expect(ids({ ...base, isHouseholdHead: true, canInvite: false, householdMemberCount: 1 })).toEqual([])
  })

  it('el teléfono solo se sugiere al titular, y se puede descartar', () => {
    expect(ids({ ...base, hasPhone: false })).toEqual([])
    expect(ids({ ...base, isHouseholdHead: true, hasPhone: false })).toEqual(['phone'])
    expect(ids({ ...base, isHouseholdHead: true, hasPhone: false, phoneDismissed: true })).toEqual([])
    const phone = computeOnboardingReminders({ ...base, isHouseholdHead: true, hasPhone: false }).find((reminder) => reminder.id === 'phone')
    expect(phone).toMatchObject({ dismissible: true, to: '/my-profile' })
  })

  it('recuerda instalar y activar los avisos solo si se pueden lograr en este equipo', () => {
    expect(ids({ ...base, device: { installed: false, notifications: 'pending' } })).toEqual(['device'])
    expect(ids({ ...base, device: { installed: true, notifications: 'pending' } })).toEqual(['device'])
    expect(ids({ ...base, device: { installed: true, notifications: 'active' } })).toEqual([])
    // Los avisos no están disponibles en el equipo (o todavía se averigua): no es un pendiente.
    expect(ids({ ...base, device: { installed: false, notifications: 'unavailable' } })).toEqual([])
    expect(ids({ ...base, device: { installed: false, notifications: undefined } })).toEqual([])
    const device = computeOnboardingReminders({ ...base, device: { notifications: 'pending' } })[0]
    expect(device).toMatchObject({ title: 'Instala Vigilia y activa los avisos', to: '/profile/notifications/devices' })
  })
})

describe('recordatorios descartados', () => {
  beforeEach(() => window.localStorage.clear())

  it('se guardan por persona y por recordatorio', () => {
    expect(isReminderDismissed('u1', 'phone')).toBe(false)
    dismissReminder('u1', 'phone')
    expect(isReminderDismissed('u1', 'phone')).toBe(true)
    expect(isReminderDismissed('u2', 'phone')).toBe(false)
    expect(isReminderDismissed('u1', 'vehicles')).toBe(false)
    expect(window.localStorage.getItem(dismissedReminderKey('u1', 'phone'))).toBe('1')
  })

  it('si el almacenamiento falla no rompe nada', () => {
    const broken = {
      getItem: () => {
        throw new Error('bloqueado')
      },
      setItem: () => {
        throw new Error('bloqueado')
      },
    } as unknown as Storage
    expect(() => dismissReminder('u1', 'phone', broken)).not.toThrow()
    expect(isReminderDismissed('u1', 'phone', broken)).toBe(false)
  })
})

describe('buildOnboardingSteps', () => {
  const ids = (steps: readonly OnboardingStepDefinition[]) => steps.map((step) => step.id as string)

  it('sin estado (carga o error), con la función apagada o sin ser elegible, son los 8 pasos de siempre', () => {
    expect(buildOnboardingSteps(undefined)).toBe(ONBOARDING_STEPS)
    expect(buildOnboardingSteps(null)).toBe(ONBOARDING_STEPS)
    expect(buildOnboardingSteps(makeBiometricState({ enabled: false }))).toBe(ONBOARDING_STEPS)
    expect(buildOnboardingSteps(makeBiometricState({ eligible: false, ineligibleReason: 'underage' }))).toBe(ONBOARDING_STEPS)
    expect(ONBOARDING_STEPS).toHaveLength(8)
  })

  it('con el registro ofrecido suma "Reconocimiento en el acceso" justo después de instalar y avisos', () => {
    const steps = buildOnboardingSteps(makeBiometricState())
    expect(steps).toHaveLength(9)
    expect(ids(steps)).toEqual(['welcome', 'profile', 'privacy', 'device', 'face', 'vehicles', 'household', 'visits', 'done'])
    expect(steps.find((step) => step.id === 'face')?.optional).toBe(true)
  })

  it('instalar y avisos sigue justo después de privacidad', () => {
    const steps = buildOnboardingSteps(makeBiometricState())
    expect(steps.findIndex((step) => step.id === 'device')).toBe(steps.findIndex((step) => step.id === 'privacy') + 1)
  })
})

describe('reanudación con el paso del rostro', () => {
  const withFace = buildOnboardingSteps(makeBiometricState())

  it('retoma en el paso guardado cuando se ofrece', () => {
    expect(resolveInitialStepIndex({ steps: withFace, stored: 'face', privacyAccepted: true })).toBe(4)
  })

  it('si quedó guardado face y ya no se ofrece, cae en el siguiente paso válido', () => {
    expect(resolveInitialStepIndex({ stored: 'face', privacyAccepted: true })).toBe(indexOf('vehicles'))
    expect(indexOfStep(ONBOARDING_STEPS, 'face')).toBe(indexOf('vehicles'))
  })

  it('sin política aceptada no pasa de privacidad aunque quede guardado face', () => {
    expect(resolveInitialStepIndex({ steps: withFace, stored: 'face', privacyAccepted: false })).toBe(2)
  })

  it('un paso guardado desconocido no existe', () => {
    expect(indexOfStep(withFace, 'nada' as never)).toBe(-1)
  })
})

describe('paso del rostro según la familia', () => {
  const ids = (steps: readonly OnboardingStepDefinition[]) => steps.map((step) => step.id as string)
  const incomplete = makeBiometricState({ consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '1.0', current: true } })
  const outdated = makeBiometricState({ consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '0.9', current: false } })

  it('sin familia y sin haber empezado son los 8 pasos', () => {
    expect(buildOnboardingSteps(makeBiometricState(), false)).toBe(ONBOARDING_STEPS)
  })

  it('con familia son 9 pasos (por defecto también)', () => {
    expect(buildOnboardingSteps(makeBiometricState(), true)).toHaveLength(9)
    expect(buildOnboardingSteps(makeBiometricState())).toHaveLength(9)
  })

  it('sin familia pero con registro a medias o autorización desactualizada, el paso se mantiene', () => {
    expect(ids(buildOnboardingSteps(incomplete, false))).toContain('face')
    expect(ids(buildOnboardingSteps(outdated, false))).toContain('face')
  })

  it('un face guardado sin familia cae en el siguiente paso válido (vehículos)', () => {
    const steps = buildOnboardingSteps(makeBiometricState(), false)
    expect(resolveInitialStepIndex({ steps, stored: 'face', privacyAccepted: true })).toBe(indexOf('vehicles'))
  })
})
