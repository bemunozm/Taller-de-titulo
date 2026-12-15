import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { CONSENT_TEXT, CURRENT_CONSENT, makeBiometricState, makeEnrollment } from '@/test/biometricsFixtures'
import { resetFakeGuide } from '@/test/facePoseGuideMock'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { BiometricState } from '@/types/biometrics'
import { FaceProfileSection } from './FaceProfileSection'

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

const fake = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), upload: vi.fn() }))
vi.mock('@/hooks/useFaceCaptureSession', async () => {
  const { createFakeFaceCaptureSession } = await import('@/test/faceCaptureSessionMock')
  return { useFaceCaptureSession: createFakeFaceCaptureSession(fake) }
})
vi.mock('@/hooks/useFacePoseGuide', () => import('@/test/facePoseGuideMock'))
vi.mock('@/hooks/useMediaQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useMediaQuery')>()),
  useIsDesktop: () => true,
}))

const THREE = [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')]

function registered(overrides: Partial<BiometricState> = {}): BiometricState {
  return makeBiometricState({ consent: { ...CURRENT_CONSENT }, enrolled: true, enrollments: THREE, ...overrides })
}

function renderSection(state: BiometricState) {
  api.getBiometricState.mockResolvedValue(state)
  return renderWithProviders(<FaceProfileSection />)
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getBiometricState.mockReset()
  resetFakeGuide()
})

describe('FaceProfileSection: registro completo', () => {
  it('muestra el estado, la fecha de autorización y las cinco posiciones', async () => {
    renderSection(registered())

    expect(await screen.findByRole('heading', { name: 'Reconocimiento en el acceso' })).toBeInTheDocument()
    expect(await screen.findByText('Completo')).toBeInTheDocument()
    expect(screen.getByText(/Autorizaste el 10 de diciembre de 2026/)).toBeInTheDocument()
    expect(screen.getByText('3 de 5 guardadas')).toBeInTheDocument()

    const list = screen.getByRole('list', { name: 'Tus tomas' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Repetir la toma de frente' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Borrar la toma hacia la derecha' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tomar la foto hacia abajo' })).toBeEnabled()
    expect(screen.getByText(/Con 3 tomas tu registro ya está completo\. Las 2 que faltan son opcionales y suman ángulos/)).toBeInTheDocument()
    // Sin imágenes del rostro en ninguna parte.
    expect(screen.queryAllByRole('img')).toHaveLength(0)
  })

  it('con menos tomas dice Incompleto y cuántas faltan', async () => {
    renderSection(registered({ enrolled: false, enrollments: [makeEnrollment('front')] }))

    expect(await screen.findByText('Incompleto')).toBeInTheDocument()
    expect(screen.getByText('Faltan 2 tomas para completar tu registro.')).toBeInTheDocument()
  })

  it('sin la toma de frente las demás "Tomar" quedan bloqueadas', async () => {
    renderSection(registered({ enrolled: false, enrollments: [] }))

    await screen.findByText('Incompleto')
    expect(screen.getByRole('button', { name: 'Tomar la foto de frente' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Tomar la foto hacia la izquierda' })).toBeDisabled()
  })

  it('borrar una toma confirma en el lugar y borra solo esa', async () => {
    const user = userEvent.setup()
    api.deleteBiometricEnrollment.mockResolvedValue(registered({ enrollments: THREE.slice(0, 2), enrolled: false }))
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Borrar la toma hacia la derecha' }))
    expect(api.deleteBiometricEnrollment).not.toHaveBeenCalled()
    const confirmation = screen.getByRole('group', { name: '¿Borrar la toma hacia la derecha?' })
    await user.click(within(confirmation).getByRole('button', { name: 'Volver' }))
    expect(screen.queryByRole('group', { name: '¿Borrar la toma hacia la derecha?' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Borrar la toma hacia la derecha' }))
    await user.click(within(screen.getByRole('group', { name: '¿Borrar la toma hacia la derecha?' })).getByRole('button', { name: 'Sí, borrar' }))

    expect(api.deleteBiometricEnrollment).toHaveBeenCalledWith('enr-right')
    expect(await screen.findByText('2 de 5 guardadas')).toBeInTheDocument()
  })

  it('"Ver la autorización que aceptaste" muestra el texto vigente tal cual', async () => {
    const user = userEvent.setup()
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: /Ver la autorización que aceptaste/ }))
    expect(screen.getByText(CONSENT_TEXT)).toBeInTheDocument()
  })

  it('"Repetir" abre la captura en el lugar con esa pose, con la cámara apagada', async () => {
    const user = userEvent.setup()
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Repetir la toma hacia la izquierda' }))

    expect(await screen.findByRole('heading', { level: 2, name: 'Gira la cabeza un poco hacia tu izquierda' })).toBeInTheDocument()
    expect(fake.start).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }))
    expect(fake.start).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Listo' }))
    expect(fake.stop).toHaveBeenCalled()
    expect(await screen.findByText('3 de 5 guardadas')).toBeInTheDocument()
  })
})

describe('FaceProfileSection: revocar', () => {
  it('confirma en el lugar y revoca; "Volver" no hace nada', async () => {
    const user = userEvent.setup()
    api.revokeBiometricConsent.mockResolvedValue(makeBiometricState({ consent: null, enrollments: [] }))
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Revocar' }))
    expect(screen.getByText('¿Revocar tu autorización?')).toBeInTheDocument()
    expect(screen.getByText('Se borran tus 3 tomas. No se puede deshacer.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Volver' }))
    expect(api.revokeBiometricConsent).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Revocar' }))
    await user.click(screen.getByRole('button', { name: 'Sí, revocar' }))

    expect(api.revokeBiometricConsent).toHaveBeenCalledTimes(1)
    // Vuelve a "sin configurar" y lo confirma.
    expect(await screen.findByText('Sin configurar')).toBeInTheDocument()
    expect(screen.getByText('Revocaste tu autorización. Se borraron tus tomas.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Configurar' })).toBeInTheDocument()
  })

  it('si falla lo dice y sigue disponible', async () => {
    const user = userEvent.setup()
    api.revokeBiometricConsent.mockRejectedValue(new ApiError('No pudimos revocar tu autorización. Inténtalo de nuevo.', 500))
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Revocar' }))
    await user.click(screen.getByRole('button', { name: 'Sí, revocar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos revocar tu autorización. Inténtalo de nuevo.')
    expect(screen.getByRole('button', { name: 'Sí, revocar' })).toBeEnabled()
  })

  it('con la función apagada y una autorización previa solo se puede revocar', async () => {
    const user = userEvent.setup()
    api.revokeBiometricConsent.mockResolvedValue(makeBiometricState({ enabled: false, consent: null }))
    renderSection(registered({ enabled: false }))

    expect(await screen.findByText('Tu condominio no tiene activo el reconocimiento en el acceso. Tu autorización sigue guardada: puedes revocarla aquí.')).toBeInTheDocument()
    expect(screen.getByText('Función apagada')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Configurar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Agregar tomas|Repetir|Tomar/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Revocar' }))
    await user.click(screen.getByRole('button', { name: 'Sí, revocar' }))
    expect(api.revokeBiometricConsent).toHaveBeenCalledTimes(1)
  })
})

describe('FaceProfileSection: sin la toma de frente', () => {
  const FOUR = [makeEnrollment('left'), makeEnrollment('right'), makeEnrollment('down'), makeEnrollment('up')]

  it('con 4 tomas y sin la de frente, "Repetir" queda deshabilitado con su explicación, y "Tomar" de frente se destaca', async () => {
    renderSection(registered({ enrollments: FOUR }))

    const takeFront = await screen.findByRole('button', { name: 'Tomar la foto de frente' })
    expect(takeFront).toBeEnabled()
    // "Tomar" de frente es el botón principal (de marca); los demás son secundarios.
    expect(takeFront.className).toContain('--btn-bg')
    const hint = screen.getByText('Primero vuelve a tomar la de frente.')
    for (const label of ['hacia la izquierda', 'hacia la derecha', 'hacia abajo', 'hacia arriba']) {
      const repeat = screen.getByRole('button', { name: `Repetir la toma ${label}` })
      expect(repeat).toBeDisabled()
      expect(repeat).toHaveAccessibleDescription('Primero vuelve a tomar la de frente.')
    }
    expect(hint).toBeVisible()
  })

  it('al borrar la toma de frente de un registro de 5 aparece la explicación', async () => {
    const user = userEvent.setup()
    const FIVE = [makeEnrollment('front'), ...FOUR]
    api.deleteBiometricEnrollment.mockResolvedValue(registered({ enrollments: FOUR }))
    renderSection(registered({ enrollments: FIVE }))

    expect(screen.queryByText('Primero vuelve a tomar la de frente.')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Borrar la toma de frente' }))
    await user.click(within(screen.getByRole('group', { name: '¿Borrar la toma de frente?' })).getByRole('button', { name: 'Sí, borrar' }))

    expect(await screen.findByText('Primero vuelve a tomar la de frente.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Repetir la toma hacia la izquierda' })).toBeDisabled()
  })
})

describe('FaceProfileSection: foco', () => {
  it('al abrir la confirmación de borrar el foco entra a su pregunta; "Volver" lo devuelve al botón Borrar', async () => {
    const user = userEvent.setup()
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Borrar la toma hacia la derecha' }))
    expect(screen.getByText('¿Borrar la toma hacia la derecha?')).toHaveFocus()

    await user.click(within(screen.getByRole('group', { name: '¿Borrar la toma hacia la derecha?' })).getByRole('button', { name: 'Volver' }))
    expect(screen.getByRole('button', { name: 'Borrar la toma hacia la derecha' })).toHaveFocus()
  })

  it('tras borrar, como el botón ya no existe, el foco va al aviso del resultado', async () => {
    const user = userEvent.setup()
    api.deleteBiometricEnrollment.mockResolvedValue(registered({ enrollments: THREE.slice(0, 2), enrolled: false }))
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Borrar la toma hacia la derecha' }))
    await user.click(within(screen.getByRole('group', { name: '¿Borrar la toma hacia la derecha?' })).getByRole('button', { name: 'Sí, borrar' }))

    const notice = await screen.findByText('Borraste la toma hacia la derecha.')
    expect(notice).toHaveFocus()
    expect(notice.closest('[role="status"]')).not.toBeNull()
  })

  it('al abrir la confirmación de revocar el foco entra a su pregunta; "Volver" lo devuelve a "Revocar"; al revocar va al aviso', async () => {
    const user = userEvent.setup()
    api.revokeBiometricConsent.mockResolvedValue(makeBiometricState({ consent: null, enrollments: [] }))
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Revocar' }))
    expect(screen.getByText('¿Revocar tu autorización?')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Volver' }))
    expect(screen.getByRole('button', { name: 'Revocar' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Revocar' }))
    await user.click(screen.getByRole('button', { name: 'Sí, revocar' }))
    expect(await screen.findByText('Revocaste tu autorización. Se borraron tus tomas.')).toHaveFocus()
  })

  it('al cerrar la captura el foco vuelve al control que la abrió', async () => {
    const user = userEvent.setup()
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Repetir la toma hacia la izquierda' }))
    expect(await screen.findByRole('heading', { level: 3, name: 'Agregar tomas' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Listo' }))

    expect(await screen.findByRole('button', { name: 'Repetir la toma hacia la izquierda' })).toHaveFocus()
  })

  it('tras encender la cámara y tras cada respuesta de una toma el foco queda en el botón principal', async () => {
    const user = userEvent.setup()
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null })
    renderSection(registered())

    await user.click(await screen.findByRole('button', { name: 'Repetir la toma hacia la izquierda' }))
    await user.click(await screen.findByRole('button', { name: 'Encender cámara' }))
    const take = screen.getByRole('button', { name: /Tomar otra/ })
    await waitFor(() => expect(take).toHaveFocus())

    await user.click(take)
    await waitFor(() => expect(screen.getByRole('button', { name: /Tomar otra/ })).toHaveFocus())
    // El resultado se anuncia por una región `status`.
    expect(screen.getByText(/La foto salió movida o borrosa/).closest('[role="status"]')).not.toBeNull()
  })
})

describe('FaceProfileSection: otros estados', () => {
  it('sin configurar explica y lleva a la autorización y la captura dentro de la sección', async () => {
    const user = userEvent.setup()
    api.grantBiometricConsent.mockResolvedValue(makeBiometricState({ consent: { ...CURRENT_CONSENT } }))
    renderSection(makeBiometricState())

    expect(await screen.findByText(/pueda reconocerte como residente cuando cruzas el acceso\. Donde tu condominio lo active, tu rostro se compara con el de quienes cruzan; solo la administración ve el resultado y no abre nada/)).toBeInTheDocument()
    expect(screen.getByText('Sin configurar')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Configurar' }))

    expect(screen.getByText(CONSENT_TEXT)).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Declaro que soy mayor de 18 años' }))
    await user.click(screen.getByRole('checkbox', { name: 'He leído y autorizo el registro de mi rostro' }))
    await user.click(screen.getByRole('button', { name: 'Autorizar y continuar' }))

    expect(api.grantBiometricConsent).toHaveBeenCalledWith({ textVersion: '2.0', adultDeclared: true })
    expect(await screen.findByRole('button', { name: 'Encender cámara' })).toBeInTheDocument()
    expect(fake.start).not.toHaveBeenCalled()
  })

  it('con la autorización cambiada pide revisarla, no muestra el texto viejo y deja revocar', async () => {
    renderSection(makeBiometricState({ consent: { ...CURRENT_CONSENT, current: false }, enrollments: THREE }))

    expect(await screen.findByText('La autorización cambió. Hay que aceptarla de nuevo para seguir con tu registro.')).toBeInTheDocument()
    expect(screen.getByText('Hay que revisarla')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revisar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revocar' })).toBeInTheDocument()
    expect(screen.getByText(/Aceptaste una versión anterior de la autorización y ya no la podemos mostrar/)).toBeInTheDocument()
    expect(screen.queryByText(CONSENT_TEXT)).not.toBeInTheDocument()
  })

  it('si no carga ofrece reintentar', async () => {
    api.getBiometricState.mockRejectedValue(new ApiError('No pudimos cargar el estado de tu registro.', 500))
    renderWithProviders(<FaceProfileSection />)

    expect(await screen.findByText('No pudimos cargar el estado de tu registro.')).toBeInTheDocument()
    api.getBiometricState.mockResolvedValue(registered())
    await userEvent.click(screen.getByRole('button', { name: /Reintentar/ }))
    expect(await screen.findByText('Completo')).toBeInTheDocument()
  })
})
