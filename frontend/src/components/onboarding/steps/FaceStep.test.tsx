import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeSessionUser } from '@/test/onboardingFixtures'
import { CONSENT_TEXT, CURRENT_CONSENT, makeBiometricState, makeEnrollment } from '@/test/biometricsFixtures'
import { consumeSpy, resetFakeGuide, setFakeGuide } from '@/test/facePoseGuideMock'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { FaceCameraStatus } from '@/hooks/useFaceCaptureSession'
import type { BiometricState } from '@/types/biometrics'
import { FaceStep } from './FaceStep'

const api = vi.hoisted(() => ({
  getBiometricState: vi.fn(),
  grantBiometricConsent: vi.fn(),
  revokeBiometricConsent: vi.fn(),
  deleteBiometricEnrollment: vi.fn(),
  uploadFaceEnrollment: vi.fn(),
  listBiometricUsers: vi.fn(),
  revokeBiometricConsentForUser: vi.fn(),
  BIOMETRIC_USERS_PAGE_SIZE: 25,
}))
vi.mock('@/api/BiometricsAPI', () => api)

const fake = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), upload: vi.fn(), cameraAfterStart: undefined as FaceCameraStatus | undefined }))
vi.mock('@/hooks/useFaceCaptureSession', async () => {
  const { createFakeFaceCaptureSession } = await import('@/test/faceCaptureSessionMock')
  return { useFaceCaptureSession: createFakeFaceCaptureSession(fake) }
})
vi.mock('@/hooks/useFacePoseGuide', () => import('@/test/facePoseGuideMock'))
vi.mock('@/hooks/useMediaQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useMediaQuery')>()),
  useIsDesktop: () => true,
}))

const props = { user: makeSessionUser(), onNext: vi.fn(), onBack: vi.fn(), onSkip: vi.fn(), goToStep: vi.fn() }

function withConsent(overrides: Partial<BiometricState> = {}): BiometricState {
  return makeBiometricState({ consent: { ...CURRENT_CONSENT }, ...overrides })
}

function renderStep(state: BiometricState) {
  api.getBiometricState.mockResolvedValue(state)
  return renderWithProviders(<FaceStep {...props} />)
}

const heading = (name: RegExp | string) => screen.findByRole('heading', { level: 1, name })

beforeEach(() => {
  vi.clearAllMocks()
  api.getBiometricState.mockReset()
  fake.upload.mockReset()
  resetFakeGuide()
})

describe('FaceStep: explicación y autorización', () => {
  it('explica qué se guarda, deja salir con "Ahora no" y no enciende la cámara', async () => {
    renderStep(makeBiometricState())

    expect(await heading('Reconocimiento en el acceso')).toBeInTheDocument()
    expect(await screen.findByText('Un código numérico de tu rostro y un recorte pequeño. La foto original no se guarda.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))
    expect(props.onSkip).toHaveBeenCalledTimes(1)
    expect(fake.start).not.toHaveBeenCalled()
  })

  it('dice para qué sirve sin prometer efectos: solo la administración ve el resultado y no abre puertas ni portones', async () => {
    renderStep(makeBiometricState())

    expect(await screen.findByText(/pueda reconocerte como residente cuando cruzas el acceso\. Es opcional/)).toBeInTheDocument()
    expect(screen.getByText('Sirve para medir si el sistema te reconoce cuando cruzas el acceso. Solo la administración ve el resultado, y no abre puertas ni portones.')).toBeInTheDocument()
    expect(screen.getByText('Revocas la autorización desde Mi perfil y se borran tus códigos y recortes.')).toBeInTheDocument()
    expect(screen.queryByText(/de inmediato/)).not.toBeInTheDocument()
  })

  it('si el servidor rechaza la versión del texto (400) se relee el estado, se muestra el texto nuevo y se desmarcan las casillas', async () => {
    const user = userEvent.setup()
    api.grantBiometricConsent.mockRejectedValue(new ApiError('Bad Request', 400))
    renderStep(makeBiometricState())

    await user.click(await screen.findByRole('button', { name: 'Ver la autorización' }))
    await user.click(screen.getByRole('checkbox', { name: 'Declaro que soy mayor de 18 años' }))
    await user.click(screen.getByRole('checkbox', { name: 'He leído y autorizo el registro de mi rostro' }))
    api.getBiometricState.mockResolvedValue(makeBiometricState({ consentTextVersion: '2.0', consentText: 'Texto nuevo de la autorización' }))
    await user.click(screen.getByRole('button', { name: 'Autorizar y continuar' }))

    expect(await screen.findByText('Texto nuevo de la autorización')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Declaro que soy mayor de 18 años' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'He leído y autorizo el registro de mi rostro' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Autorizar y continuar' })).toBeDisabled()
    // El mensaje técnico del servidor no se muestra crudo.
    expect(screen.queryByText('Bad Request')).not.toBeInTheDocument()
  })

  it('muestra el texto del servidor tal cual y las dos casillas habilitan el botón', async () => {
    const user = userEvent.setup()
    api.grantBiometricConsent.mockResolvedValue(withConsent())
    renderStep(makeBiometricState())

    await user.click(await screen.findByRole('button', { name: 'Ver la autorización' }))
    expect(await heading('Autoriza el registro de tu rostro')).toBeInTheDocument()
    expect(screen.getByText(CONSENT_TEXT)).toBeInTheDocument()

    const authorize = screen.getByRole('button', { name: 'Autorizar y continuar' })
    expect(authorize).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Declaro que soy mayor de 18 años' }))
    expect(authorize).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'He leído y autorizo el registro de mi rostro' }))
    expect(authorize).toBeEnabled()

    await user.click(authorize)
    expect(api.grantBiometricConsent).toHaveBeenCalledWith({ textVersion: '1.1', adultDeclared: true })
    // Con la autorización vigente pasa a la captura, con la cámara apagada.
    expect(await heading('Toma tus fotos')).toBeInTheDocument()
    expect(fake.start).not.toHaveBeenCalled()
  })

  it('sin texto del servidor no se puede autorizar', async () => {
    const user = userEvent.setup()
    renderStep(makeBiometricState({ consentText: null }))

    expect(await screen.findByText('No pudimos cargar la autorización. Vuelve a intentarlo más tarde.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver la autorización' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Ver la autorización' }))
    expect(api.grantBiometricConsent).not.toHaveBeenCalled()
  })

  it('si el servidor rechaza la autorización lo dice en el lugar', async () => {
    const user = userEvent.setup()
    api.grantBiometricConsent.mockRejectedValue(new ApiError('No pudimos guardar tu autorización. Inténtalo de nuevo.', 500))
    renderStep(makeBiometricState())

    await user.click(await screen.findByRole('button', { name: 'Ver la autorización' }))
    await user.click(screen.getByRole('checkbox', { name: 'Declaro que soy mayor de 18 años' }))
    await user.click(screen.getByRole('checkbox', { name: 'He leído y autorizo el registro de mi rostro' }))
    await user.click(screen.getByRole('button', { name: 'Autorizar y continuar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos guardar tu autorización. Inténtalo de nuevo.')
    expect(screen.getByRole('heading', { level: 1, name: 'Autoriza el registro de tu rostro' })).toBeInTheDocument()
  })

  it('si la autorización cambió entra directo a ella, con un aviso', async () => {
    renderStep(makeBiometricState({ consent: { ...CURRENT_CONSENT, current: false } }))

    expect(await heading('Autoriza el registro de tu rostro')).toBeInTheDocument()
    expect(screen.getByText('La autorización cambió. Léela de nuevo y acéptala para seguir con tu registro.')).toBeInTheDocument()
  })
})

describe('FaceStep: captura', () => {
  it('con la autorización vigente entra a la captura y la cámara NO se pide al montar', async () => {
    renderStep(withConsent())

    expect(await heading('Toma tus fotos')).toBeInTheDocument()
    expect(screen.getByText('La cámara está apagada')).toBeInTheDocument()
    expect(fake.start).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Tomar foto' })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Encender cámara' }))
    expect(fake.start).toHaveBeenCalledTimes(1)
    expect(await screen.findByLabelText('Vista previa de tu cámara')).toBeInTheDocument()
    expect(screen.getByLabelText('Vista previa de tu cámara')).toHaveAttribute('playsinline')
    expect(screen.getByRole('button', { name: 'Tomar foto' })).toBeEnabled()
  })

  it('tras encender la cámara el foco queda en "Tomar foto" y tras la respuesta de una toma vuelve ahí', async () => {
    const user = userEvent.setup()
    renderStep(withConsent())
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))

    const take = screen.getByRole('button', { name: 'Tomar foto' })
    await waitFor(() => expect(take).toHaveFocus())

    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null })
    await user.click(take)
    const retake = await screen.findByRole('button', { name: 'Tomar otra' })
    await waitFor(() => expect(retake).toHaveFocus())
    expect(screen.getByText(/La foto salió movida o borrosa/).closest('[role="status"]')).not.toBeNull()
  })

  it('captura automática: con la guía lista dispara la toma una sola vez, con la misma ruta que el botón', async () => {
    const user = userEvent.setup()
    renderStep(withConsent())
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null })

    act(() => setFakeGuide({ status: 'ready', readyPose: 'front', faces: 1 }))

    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    expect(consumeSpy.calls).toBe(1)
    expect(await screen.findByText(/La foto salió movida o borrosa/)).toBeInTheDocument()
    // El botón manual sigue disponible como respaldo.
    expect(screen.getByRole('button', { name: 'Tomar otra' })).toBeEnabled()
    expect(fake.upload).toHaveBeenCalledTimes(1)
  })

  it('captura automática: sin cámara en vivo no dispara', async () => {
    renderStep(withConsent())
    await heading('Toma tus fotos')
    act(() => setFakeGuide({ status: 'ready', readyPose: 'front', faces: 1 }))
    expect(fake.upload).not.toHaveBeenCalled()
    expect(consumeSpy.calls).toBe(0)
  })

  it('captura automática: con la guía lista y la cámara en vivo avisa que la foto se toma sola; sin guía no lo dice', async () => {
    const user = userEvent.setup()
    renderStep(withConsent())
    await heading('Toma tus fotos')
    const note = 'La foto se toma sola cuando estés en posición. También puedes usar «Tomar foto».'
    expect(screen.queryByText(note)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    // Guía no disponible (o cargando): no se promete nada.
    expect(screen.queryByText(note)).not.toBeInTheDocument()

    act(() => setFakeGuide({ status: 'ready', faces: 0 }))
    expect(screen.getByText(note)).toBeInTheDocument()
  })

  it('al fallar el encendido de la cámara el foco vuelve a "Reintentar"', async () => {
    fake.cameraAfterStart = 'denied'
    try {
      const user = userEvent.setup()
      renderStep(withConsent())
      await heading('Toma tus fotos')
      await user.click(screen.getByRole('button', { name: 'Encender cámara' }))

      const retry = await screen.findByRole('button', { name: 'Reintentar' })
      await waitFor(() => expect(retry).toHaveFocus())
    } finally {
      fake.cameraAfterStart = undefined
    }
  })

  it('con las cinco tomas hechas apaga la cámara y muestra directamente el resultado, sin pedir otra toma', async () => {
    const user = userEvent.setup()
    const four = [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right'), makeEnrollment('down')]
    renderStep(withConsent({ enrollments: four }))
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    await user.click(screen.getByRole('button', { name: /Hacia arriba/ }))
    fake.upload.mockResolvedValue({
      kind: 'accepted',
      enrollment: makeEnrollment('up'),
      state: withConsent({ enrolled: true, enrollments: [...four, makeEnrollment('up')] }),
    })

    await user.click(screen.getByRole('button', { name: 'Tomar otra toma' }))

    expect(await heading('Tu rostro quedó registrado')).toBeInTheDocument()
    expect(screen.getByText('5 tomas guardadas. La cámara ya está apagada.')).toBeInTheDocument()
    expect(fake.stop).toHaveBeenCalled()
    expect(screen.queryByLabelText('Vista previa de tu cámara')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Tomar otra/ })).not.toBeInTheDocument()
    // El foco queda en el título del resultado.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Tu rostro quedó registrado' })).toHaveFocus())
  })

  it('las demás tomas quedan bloqueadas hasta tener la de frente', async () => {
    renderStep(withConsent())
    await heading('Toma tus fotos')

    for (const name of [/Hacia la izquierda/, /Hacia la derecha/, /Hacia abajo/, /Hacia arriba/]) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    expect(screen.getByText('Se desbloquean después de la toma de frente')).toBeInTheDocument()
  })

  it('una toma aceptada propone la siguiente, sin avanzar sola', async () => {
    const user = userEvent.setup()
    renderStep(withConsent())
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    fake.upload.mockResolvedValue({
      kind: 'accepted',
      enrollment: makeEnrollment('front'),
      state: withConsent({ enrollments: [makeEnrollment('front')] }),
    })

    await user.click(screen.getByRole('button', { name: 'Tomar foto' }))

    expect(await screen.findByText('Toma de frente guardada')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Gira la cabeza un poco hacia tu izquierda' })).toBeInTheDocument()
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(props.onNext).not.toHaveBeenCalled()
  })

  it('una toma rechazada muestra el motivo en línea, sin avisos flotantes', async () => {
    const user = userEvent.setup()
    renderStep(withConsent({ enrollments: [makeEnrollment('front')] }))
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    await user.click(screen.getByRole('button', { name: /Hacia la izquierda/ }))
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'wrong_pose', detectedPose: 'front', yaw: null, pitch: null })

    await user.click(screen.getByRole('button', { name: 'Tomar foto' }))

    const notice = await screen.findByText('Parece que miras de frente. Gira la cabeza un poco hacia tu izquierda y toma otra.')
    expect(notice.closest('[role="status"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Tomar otra' })).toBeEnabled()
  })

  it('un error reintentable con espera deshabilita el botón y lo dice', async () => {
    const user = userEvent.setup()
    renderStep(withConsent())
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    fake.upload.mockResolvedValue({ kind: 'error', code: 'busy', status: 429, retryAfterSeconds: 8 })

    await user.click(screen.getByRole('button', { name: 'Tomar foto' }))

    expect(await screen.findByText(/El servicio está ocupado en este momento\. Espera unos segundos y toma otra\. Puedes reintentar en 8 s\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tomar foto' })).toBeDisabled()
  })

  it('cámara bloqueada: lo explica y ofrece reintentar', async () => {
    fake.cameraAfterStart = 'denied'
    try {
      const user = userEvent.setup()
      renderStep(withConsent())
      await heading('Toma tus fotos')
      await user.click(screen.getByRole('button', { name: 'Encender cámara' }))

      expect(await screen.findByText('El permiso de la cámara está bloqueado. Actívalo en la configuración del navegador y vuelve a intentarlo.')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Reintentar' }))
      expect(fake.start).toHaveBeenCalledTimes(2)
    } finally {
      fake.cameraAfterStart = undefined
    }
  })

  it('"Terminar después" apaga la cámara y avanza dejando el registro incompleto', async () => {
    const user = userEvent.setup()
    renderStep(withConsent())
    await heading('Toma tus fotos')
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))

    await user.click(screen.getByRole('button', { name: 'Terminar después' }))

    expect(fake.stop).toHaveBeenCalled()
    expect(props.onSkip).toHaveBeenCalledTimes(1)
  })

  it('con el mínimo cumplido avisa que quedó registrado y ofrece "Terminar", que apaga la cámara y muestra el resultado', async () => {
    const user = userEvent.setup()
    renderStep(withConsent({ enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] }))
    await heading('Toma tus fotos')

    expect(screen.getByText('Tu rostro ya quedó registrado')).toBeInTheDocument()
    expect(screen.getByText('Puedes sumar 2 tomas más (opcional).')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tomar otra toma' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Terminar' }))

    expect(fake.stop).toHaveBeenCalled()
    expect(await heading('Tu rostro quedó registrado')).toBeInTheDocument()
    expect(screen.getByText('3 tomas guardadas. La cámara ya está apagada.')).toBeInTheDocument()
    expect(screen.getByText('Puedes revisar, repetir o borrar tus tomas en Mi perfil.')).toBeInTheDocument()
    expect(screen.queryAllByRole('img')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(props.onNext).toHaveBeenCalledTimes(1)
  })
})

describe('FaceStep: ya registrada y casos límite', () => {
  it('quien ya está registrada va directo al resultado', async () => {
    renderStep(withConsent({ enrolled: true, enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] }))

    expect(await heading('Tu rostro quedó registrado')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Tomas guardadas' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
  })

  it('si la función ya no se ofrece lo dice y deja continuar', async () => {
    renderStep(makeBiometricState({ enabled: false }))

    expect(await screen.findByText('Esta función no está disponible por ahora. Puedes seguir con el resto de la configuración.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(props.onNext).toHaveBeenCalled()
  })

  it('si no carga el estado ofrece reintentar', async () => {
    api.getBiometricState.mockRejectedValue(new ApiError('No pudimos cargar el estado de tu registro.', 500))
    renderWithProviders(<FaceStep {...props} />)

    await waitFor(() => expect(screen.getByText('No pudimos cargar el estado de tu registro.')).toBeInTheDocument())
  })
})
