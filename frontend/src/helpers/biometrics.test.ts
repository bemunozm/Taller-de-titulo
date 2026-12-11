import { describe, expect, it } from 'vitest'
import { ONBOARDING_STEP_IDS, ONBOARDING_STEPS, computeOnboardingReminders } from '@/helpers/onboarding'
import { buildOnboardingSummary } from '@/helpers/onboardingSummary'
import { CONSENT_TEXT, CURRENT_CONSENT, makeBiometricState, makeEnrollment } from '@/test/biometricsFixtures'
import { makeHousehold, makeSessionUser } from '@/test/onboardingFixtures'
import {
  FACE_ONBOARDING_STEP,
  buildConsentPayload,
  buildFaceSummaryRow,
  canCapturePose,
  canRequestConsent,
  consentTextOf,
  computeFaceReminder,
  enrollmentForPose,
  faceEnrollmentStatus,
  faceProgress,
  isFaceEnrollmentOffered,
  isFaceInvitationDue,
  needsAdultDeclaration,
} from './biometrics'

const consented = (overrides = {}) => makeBiometricState({ consent: { ...CURRENT_CONSENT }, ...overrides })

describe('faceEnrollmentStatus', () => {
  it('apagado por el servidor: disabled, aunque haya un consentimiento', () => {
    expect(faceEnrollmentStatus(makeBiometricState({ enabled: false }))).toBe('disabled')
    expect(faceEnrollmentStatus(consented({ enabled: false }))).toBe('disabled')
  })

  it('menor de edad: underage', () => {
    expect(faceEnrollmentStatus(makeBiometricState({ eligible: false, ineligibleReason: 'underage' }))).toBe('underage')
  })

  it('no elegible por un motivo desconocido: disabled, no se inventa underage', () => {
    expect(faceEnrollmentStatus(makeBiometricState({ eligible: false, ineligibleReason: 'unknown' }))).toBe('disabled')
    expect(faceEnrollmentStatus(makeBiometricState({ eligible: false, ineligibleReason: null }))).toBe('disabled')
  })

  it('sin consentimiento: no_consent', () => {
    expect(faceEnrollmentStatus(makeBiometricState())).toBe('no_consent')
  })

  it('consentimiento de una versión anterior: consent_outdated, aunque queden tomas', () => {
    const state = makeBiometricState({
      consent: { ...CURRENT_CONSENT, textVersion: '0.9', current: false },
      enrollments: [makeEnrollment('front')],
    })
    expect(faceEnrollmentStatus(state)).toBe('consent_outdated')
  })

  it('con consentimiento y tomas insuficientes: incomplete', () => {
    expect(faceEnrollmentStatus(consented())).toBe('incomplete')
    expect(faceEnrollmentStatus(consented({ enrollments: [makeEnrollment('front')] }))).toBe('incomplete')
  })

  it('lo completo lo dice el servidor (`enrolled`)', () => {
    expect(faceEnrollmentStatus(consented({ enrolled: true, enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] }))).toBe('enrolled')
  })
})

describe('elegibilidad y declaración de mayoría de edad', () => {
  it('se ofrece solo si está habilitado, es elegible y no hay motivo', () => {
    expect(isFaceEnrollmentOffered(makeBiometricState())).toBe(true)
    expect(isFaceEnrollmentOffered(makeBiometricState({ enabled: false }))).toBe(false)
    expect(isFaceEnrollmentOffered(makeBiometricState({ eligible: false }))).toBe(false)
    expect(isFaceEnrollmentOffered(makeBiometricState({ ineligibleReason: 'underage' }))).toBe(false)
    expect(isFaceEnrollmentOffered(undefined)).toBe(false)
    expect(isFaceEnrollmentOffered(null)).toBe(false)
  })

  it('pide la declaración mientras la persona sea elegible y el paso se ofrezca', () => {
    expect(needsAdultDeclaration(makeBiometricState({ adultDeclarationRequired: true }))).toBe(true)
    expect(needsAdultDeclaration(makeBiometricState({ adultDeclarationRequired: false }))).toBe(false)
    expect(needsAdultDeclaration(makeBiometricState({ adultDeclarationRequired: true, enabled: false }))).toBe(false)
    expect(needsAdultDeclaration(makeBiometricState({ adultDeclarationRequired: false, eligible: false, ineligibleReason: 'underage' }))).toBe(false)
  })

  it('el cuerpo del consentimiento lleva SIEMPRE la declaración: sin ella no hay cuerpo', () => {
    const state = makeBiometricState()
    expect(buildConsentPayload(state)).toBeNull()
    expect(buildConsentPayload(state, { adultDeclared: false })).toBeNull()
    expect(buildConsentPayload(state, { adultDeclared: true })).toEqual({ textVersion: '1.1', adultDeclared: true })
    // También si el servidor (o una cuenta con edad registrada) no marcó adultDeclarationRequired.
    expect(buildConsentPayload(makeBiometricState({ adultDeclarationRequired: false }))).toBeNull()
  })

  it('sin versión de texto no hay cuerpo', () => {
    expect(buildConsentPayload(makeBiometricState({ consentTextVersion: '' }), { adultDeclared: true })).toBeNull()
  })

  it('sin el texto exacto no se puede pedir el consentimiento ni armar el cuerpo', () => {
    const noText = makeBiometricState({ consentText: null })
    expect(consentTextOf(noText)).toBeNull()
    expect(canRequestConsent(noText)).toBe(false)
    expect(buildConsentPayload(noText, { adultDeclared: true })).toBeNull()
    expect(canRequestConsent(makeBiometricState({ consentText: '   ' }))).toBe(false)
  })

  it('con el texto, versión y paso ofrecido se puede pedir; apagado o no elegible, no', () => {
    expect(canRequestConsent(makeBiometricState())).toBe(true)
    expect(consentTextOf(makeBiometricState())).toBe(CONSENT_TEXT)
    expect(canRequestConsent(makeBiometricState({ enabled: false }))).toBe(false)
    expect(canRequestConsent(makeBiometricState({ eligible: false, ineligibleReason: 'underage' }))).toBe(false)
    expect(canRequestConsent(makeBiometricState({ consentTextVersion: '' }))).toBe(false)
    expect(canRequestConsent(null)).toBe(false)
    expect(canRequestConsent(undefined)).toBe(false)
  })
})

describe('faceProgress', () => {
  it('sin tomas: faltan las 3 y la siguiente es el frente', () => {
    const progress = faceProgress(makeBiometricState())
    expect(progress).toMatchObject({ done: [], missingRequired: ['front'], remaining: 3, complete: false, next: 'front', atLimit: false, minPoses: 3 })
    expect(progress.pending).toEqual(['front', 'left', 'right', 'down', 'up'])
  })

  it('falta el frente aunque haya otras: lo requerido va primero', () => {
    const progress = faceProgress(makeBiometricState({ enrollments: [makeEnrollment('left'), makeEnrollment('right'), makeEnrollment('down')] }))
    expect(progress.done).toEqual(['left', 'right', 'down'])
    expect(progress.missingRequired).toEqual(['front'])
    // Hay 3 tomas (el mínimo) pero falta lo requerido: queda 1.
    expect(progress.remaining).toBe(1)
    expect(progress.complete).toBe(false)
    expect(progress.next).toBe('front')
  })

  it('el frente va primero aunque el servidor no lo marque como requerido', () => {
    const state = makeBiometricState({ requiredPoses: [], enrollments: [makeEnrollment('left')] })
    expect(faceProgress(state).next).toBe('front')
    expect(faceProgress(makeBiometricState({ requiredPoses: [] })).next).toBe('front')
  })

  it('con el frente y una más, falta 1 y la siguiente sigue el orden front, left, right, down, up', () => {
    const progress = faceProgress(makeBiometricState({ enrollments: [makeEnrollment('front'), makeEnrollment('right')] }))
    expect(progress.remaining).toBe(1)
    expect(progress.next).toBe('left')
    expect(progress.pending).toEqual(['left', 'down', 'up'])
  })

  it('cumple lo requerido y el mínimo: completo, y la siguiente sugerida sigue siendo la próxima pendiente', () => {
    const progress = faceProgress(makeBiometricState({ enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] }))
    expect(progress).toMatchObject({ remaining: 0, complete: true, next: 'down' })
  })

  it('con todas las poses no queda siguiente', () => {
    const all = (['front', 'left', 'right', 'down', 'up'] as const).map((pose) => makeEnrollment(pose))
    expect(faceProgress(makeBiometricState({ enrollments: all }))).toMatchObject({ pending: [], next: null, complete: true })
  })

  it('respeta lo que el servidor pide (otro mínimo y otras poses requeridas)', () => {
    const state = makeBiometricState({ minPoses: 2, requiredPoses: ['front', 'left'], enrollments: [makeEnrollment('front')] })
    const progress = faceProgress(state)
    expect(progress.missingRequired).toEqual(['left'])
    expect(progress.remaining).toBe(1)
    expect(progress.next).toBe('left')
  })

  it('en el tope de tomas, atLimit; repetir una existente sigue permitido y una nueva no', () => {
    const state = makeBiometricState({ maxEnrollments: 2, enrollments: [makeEnrollment('front'), makeEnrollment('left')] })
    expect(faceProgress(state).atLimit).toBe(true)
    expect(canCapturePose(state, 'front')).toBe(true)
    expect(canCapturePose(state, 'right')).toBe(false)
    expect(canCapturePose(makeBiometricState({ poses: ['front'] }), 'left')).toBe(false)
  })

  it('ninguna pose distinta del frente se puede capturar hasta que el frente esté registrado', () => {
    const empty = makeBiometricState()
    expect(canCapturePose(empty, 'front')).toBe(true)
    for (const pose of ['left', 'right', 'down', 'up'] as const) expect(canCapturePose(empty, pose)).toBe(false)
    // Aunque haya otras tomas (p. ej. el frente se borró), sin frente no se suben más.
    expect(canCapturePose(makeBiometricState({ enrollments: [makeEnrollment('left')] }), 'right')).toBe(false)
    const withFront = makeBiometricState({ enrollments: [makeEnrollment('front')] })
    for (const pose of ['left', 'right', 'down', 'up'] as const) expect(canCapturePose(withFront, pose)).toBe(true)
  })

  it('encuentra la toma de una pose', () => {
    const state = makeBiometricState({ enrollments: [makeEnrollment('left')] })
    expect(enrollmentForPose(state, 'left')?.id).toBe('enr-left')
    expect(enrollmentForPose(state, 'up')).toBeNull()
  })
})

describe('paso del asistente', () => {
  it('el descriptor tiene la forma de un paso y su id está en los del asistente, tras instalar y avisos', () => {
    expect(FACE_ONBOARDING_STEP).toEqual({ id: 'face', title: 'Reconocimiento en el acceso', optional: true })
    expect(ONBOARDING_STEP_IDS as readonly string[]).toContain('face')
    expect(ONBOARDING_STEP_IDS.indexOf('face')).toBe(ONBOARDING_STEP_IDS.indexOf('device') + 1)
    // La lista fija es la de 8 pasos: el del rostro solo entra con buildOnboardingSteps.
    expect(ONBOARDING_STEPS.map((step) => step.id as string)).not.toContain('face')
  })

  it('el resumen y los recordatorios existentes no mencionan el paso', () => {
    const summary = buildOnboardingSummary({ user: makeSessionUser(), vehicleCount: 0, visitCount: 0, household: makeHousehold() })
    expect(summary.map((row) => row.id as string)).not.toContain('face')
    const reminders = computeOnboardingReminders({ vehicleCount: 0, isHouseholdHead: true, householdMemberCount: 1, hasPhone: false })
    expect(reminders.map((reminder) => reminder.id as string)).not.toContain('face')
  })
})

describe('resumen final con el paso del rostro', () => {
  const base = { user: makeSessionUser(), vehicleCount: 0, visitCount: 0, household: makeHousehold(), device: { installed: true, notifications: 'active' as const } }

  it('suma la fila del rostro justo después de instalación y avisos', () => {
    const ids = buildOnboardingSummary({ ...base, face: makeBiometricState() }).map((row) => row.id as string)
    expect(ids).toEqual(['privacy', 'profile', 'device', 'face', 'vehicles', 'household', 'visits'])
  })

  it('sin estado o con la función apagada no hay fila', () => {
    expect(buildOnboardingSummary({ ...base, face: undefined }).map((row) => row.id as string)).not.toContain('face')
    expect(buildOnboardingSummary({ ...base, face: makeBiometricState({ enabled: false }) }).map((row) => row.id as string)).not.toContain('face')
  })
})

describe('buildFaceSummaryRow', () => {
  it('misma forma que las filas del resumen', () => {
    const row = buildFaceSummaryRow(makeBiometricState())
    const reference = buildOnboardingSummary({ user: makeSessionUser(), vehicleCount: 0, visitCount: 0, household: makeHousehold() })[0]
    expect(Object.keys(row ?? {}).sort()).toEqual(Object.keys(reference).sort())
  })

  it('sin dato, o si no se ofrece, no hay fila', () => {
    expect(buildFaceSummaryRow(undefined)).toBeNull()
    expect(buildFaceSummaryRow(null)).toBeNull()
    expect(buildFaceSummaryRow(makeBiometricState({ enabled: false }))).toBeNull()
    expect(buildFaceSummaryRow(makeBiometricState({ eligible: false, ineligibleReason: 'underage' }))).toBeNull()
  })

  it('sin consentimiento: pendiente y se vuelve al paso', () => {
    expect(buildFaceSummaryRow(makeBiometricState())).toEqual({
      id: 'face',
      label: 'Reconocimiento en el acceso',
      done: false,
      detail: 'Aún no lo configuras.',
      fixStep: 'face',
    })
  })

  it('texto del consentimiento viejo: pide aceptar de nuevo', () => {
    const row = buildFaceSummaryRow(makeBiometricState({ consent: { ...CURRENT_CONSENT, current: false } }))
    expect(row).toMatchObject({ done: false, fixStep: 'face', detail: 'Falta aceptar de nuevo la autorización actualizada.' })
  })

  it('incompleto: dice cuántas tomas faltan', () => {
    expect(buildFaceSummaryRow(consented({ enrollments: [makeEnrollment('front')] }))).toMatchObject({ done: false, detail: 'Faltan 2 tomas para terminar.' })
    expect(buildFaceSummaryRow(consented({ enrollments: [makeEnrollment('front'), makeEnrollment('left')] }))).toMatchObject({ detail: 'Faltan 1 toma para terminar.' })
  })

  it('completo: hecho y sin paso al que volver', () => {
    const state = consented({ enrolled: true, enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] })
    expect(buildFaceSummaryRow(state)).toMatchObject({ done: true, fixStep: null, detail: 'Listo: 3 tomas registradas.' })
    const one = consented({ enrolled: true, enrollments: [makeEnrollment('front')] })
    expect(buildFaceSummaryRow(one)?.detail).toBe('Listo: 1 toma registrada.')
  })
})

describe('computeFaceReminder', () => {
  it('misma forma que los recordatorios de Inicio', () => {
    const reminder = computeFaceReminder({ state: makeBiometricState() })
    const [reference] = computeOnboardingReminders({ vehicleCount: 0, isHouseholdHead: false, householdMemberCount: undefined, hasPhone: true })
    expect(Object.keys(reminder ?? {}).sort()).toEqual(Object.keys(reference).sort())
    expect(reminder).toMatchObject({ id: 'face', to: null, dismissible: true })
  })

  it('sin dato, no se ofrece, descartado o completo: sin recordatorio', () => {
    expect(computeFaceReminder({ state: undefined })).toBeNull()
    expect(computeFaceReminder({ state: makeBiometricState({ enabled: false }) })).toBeNull()
    expect(computeFaceReminder({ state: makeBiometricState(), dismissed: ['face'] })).toBeNull()
    expect(computeFaceReminder({ state: consented({ enrolled: true }) })).toBeNull()
  })

  it('cada aviso se descarta por separado: descartar uno no oculta los otros', () => {
    const outdated = makeBiometricState({ consent: { ...CURRENT_CONSENT, current: false } })
    const incomplete = consented({ enrollments: [makeEnrollment('front')] })

    expect(computeFaceReminder({ state: makeBiometricState() })).toMatchObject({ id: 'face' })
    expect(computeFaceReminder({ state: incomplete })).toMatchObject({ id: 'face-finish' })
    expect(computeFaceReminder({ state: outdated })).toMatchObject({ id: 'face-review' })

    // Descartar "Reconocimiento en el acceso" y "Termina tu registro" NO oculta "Revisa tu autorización".
    expect(computeFaceReminder({ state: outdated, dismissed: ['face', 'face-finish'] })).toMatchObject({ id: 'face-review', title: 'Revisa tu autorización' })
    expect(computeFaceReminder({ state: incomplete, dismissed: ['face', 'face-review'] })).toMatchObject({ id: 'face-finish' })
    expect(computeFaceReminder({ state: makeBiometricState(), dismissed: ['face-finish', 'face-review'] })).toMatchObject({ id: 'face' })
    // Sí se oculta el aviso que se descartó.
    expect(computeFaceReminder({ state: outdated, dismissed: ['face-review'] })).toBeNull()
    expect(computeFaceReminder({ state: incomplete, dismissed: ['face-finish'] })).toBeNull()
  })

  it('cambia según lo que falta y usa el destino que se le pase', () => {
    expect(computeFaceReminder({ state: makeBiometricState(), to: '/my-profile' })).toMatchObject({ actionLabel: 'Configurar', to: '/my-profile' })
    expect(computeFaceReminder({ state: makeBiometricState({ consent: { ...CURRENT_CONSENT, current: false } }) })).toMatchObject({ actionLabel: 'Revisar' })
    expect(computeFaceReminder({ state: consented({ enrollments: [makeEnrollment('front')] }) })).toMatchObject({ actionLabel: 'Continuar', detail: 'Faltan 2 tomas para completarlo.' })
  })
})

describe('invitación activa según la familia (invite)', () => {
  const outdated = makeBiometricState({ consent: { ...CURRENT_CONSENT, current: false } })
  const incomplete = consented({ enrollments: [makeEnrollment('front')] })
  const enrolled = consented({ enrolled: true, enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] })

  it('isFaceInvitationDue: sin familia solo para quien ya empezó; siempre exige que se ofrezca', () => {
    expect(isFaceInvitationDue(makeBiometricState(), true)).toBe(true)
    expect(isFaceInvitationDue(makeBiometricState(), false)).toBe(false)
    expect(isFaceInvitationDue(outdated, false)).toBe(true)
    expect(isFaceInvitationDue(incomplete, false)).toBe(true)
    expect(isFaceInvitationDue(enrolled, false)).toBe(true)
    expect(isFaceInvitationDue(undefined, true)).toBe(false)
    expect(isFaceInvitationDue(makeBiometricState({ enabled: false }), true)).toBe(false)
    expect(isFaceInvitationDue(consented({ enabled: false }), false)).toBe(false)
  })

  it('computeFaceReminder sin familia: no invita, pero sí recuerda continuar o revisar', () => {
    expect(computeFaceReminder({ state: makeBiometricState(), invite: false })).toBeNull()
    expect(computeFaceReminder({ state: incomplete, invite: false })).toMatchObject({ id: 'face-finish' })
    expect(computeFaceReminder({ state: outdated, invite: false })).toMatchObject({ id: 'face-review' })
    expect(computeFaceReminder({ state: makeBiometricState(), invite: true })).toMatchObject({ id: 'face' })
  })

  it('buildFaceSummaryRow sin familia: sin fila de invitación, con fila si ya empezó', () => {
    expect(buildFaceSummaryRow(makeBiometricState(), false)).toBeNull()
    expect(buildFaceSummaryRow(incomplete, false)).toMatchObject({ id: 'face', fixStep: 'face' })
    expect(buildFaceSummaryRow(outdated, false)).toMatchObject({ id: 'face', fixStep: 'face' })
    expect(buildFaceSummaryRow(enrolled, false)).toMatchObject({ done: true })
  })

  it('buildOnboardingSummary con inviteFace=false omite la fila de invitación', () => {
    const base = { user: makeSessionUser(), vehicleCount: 0, visitCount: 0, household: makeHousehold(), device: { installed: true, notifications: 'active' as const } }
    expect(buildOnboardingSummary({ ...base, face: makeBiometricState(), inviteFace: false }).map((row) => row.id as string)).not.toContain('face')
    expect(buildOnboardingSummary({ ...base, face: incomplete, inviteFace: false }).map((row) => row.id as string)).toContain('face')
  })
})
