import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceCameraStatus } from '@/hooks/useFaceCaptureSession'
import { makeBiometricState, makeEnrollment } from '@/test/biometricsFixtures'
import { consumeSpy, resetFakeGuide, setFakeGuide } from '@/test/facePoseGuideMock'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { BiometricPose, BiometricState } from '@/types/biometrics'
import { useFaceCaptureController } from './useFaceCaptureController'

vi.mock('@/api/BiometricsAPI', () => ({
  getBiometricState: vi.fn(),
  grantBiometricConsent: vi.fn(),
  revokeBiometricConsent: vi.fn(),
  deleteBiometricEnrollment: vi.fn(),
  uploadFaceEnrollment: vi.fn(),
  listBiometricUsers: vi.fn(),
  revokeBiometricConsentForUser: vi.fn(),
  BIOMETRIC_USERS_PAGE_SIZE: 25,
}))

const fake = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), upload: vi.fn(), cameraAfterStart: undefined as FaceCameraStatus | undefined }))
vi.mock('@/hooks/useFaceCaptureSession', async () => {
  const { createFakeFaceCaptureSession } = await import('@/test/faceCaptureSessionMock')
  return { useFaceCaptureSession: createFakeFaceCaptureSession(fake) }
})
vi.mock('@/hooks/useFacePoseGuide', () => import('@/test/facePoseGuideMock'))

const ACCEPTED = { kind: 'accepted', enrollment: null, state: null } as const

function setup(state: BiometricState, initialPose?: BiometricPose) {
  const client = createTestQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useFaceCaptureController(state, { initialPose }), { wrapper })
}

function turnOn(hook: ReturnType<typeof setup>) {
  act(() => hook.result.current.session.start())
  expect(hook.result.current.session.cameraStatus).toBe('live')
}

beforeEach(() => {
  vi.clearAllMocks()
  fake.upload.mockReset()
  fake.cameraAfterStart = undefined
  resetFakeGuide()
})

describe('useFaceCaptureController: captura automática', () => {
  it('con la cámara en vivo y la guía lista dispara la toma una sola vez, por la misma ruta que el botón', async () => {
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null })
    const hook = setup(makeBiometricState())
    turnOn(hook)

    act(() => setFakeGuide({ status: 'ready', readyPose: 'front' }))
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    expect(consumeSpy.calls).toBe(1)
    await waitFor(() => expect(hook.result.current.session.poseStates.front.status).toBe('rejected'))

    // Tras un rechazo no vuelve a disparar sin un nuevo "listo" (que exige salir de la zona y volver).
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)

    // Un nuevo "listo" sí dispara.
    act(() => setFakeGuide({ readyPose: 'front' }))
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(2))
  })

  it('aceptada: avanza a la siguiente pose como con el botón (la persona sigue eligiendo las poses)', async () => {
    fake.upload.mockResolvedValue(ACCEPTED)
    const state = makeBiometricState()
    const hook = setup(state)
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready', readyPose: 'front' }))
    await waitFor(() => expect(hook.result.current.session.poseStates.front.status).toBe('accepted'))
    expect(fake.upload).toHaveBeenCalledTimes(1)
  })

  it('no dispara con la cámara apagada', async () => {
    const hook = setup(makeBiometricState())
    act(() => setFakeGuide({ status: 'ready', readyPose: 'front' }))
    await act(async () => {})
    expect(fake.upload).not.toHaveBeenCalled()
    expect(consumeSpy.calls).toBe(0)
    expect(hook.result.current.primary.disabled).toBe(true)
  })

  it('no dispara con la pose bloqueada (sin la toma de frente)', async () => {
    const hook = setup(makeBiometricState(), 'left')
    turnOn(hook)
    expect(hook.result.current.primary.disabled).toBe(true)
    act(() => setFakeGuide({ status: 'ready', readyPose: 'left' }))
    await act(async () => {})
    expect(fake.upload).not.toHaveBeenCalled()
  })

  it('con una pose desbloqueada sí dispara la pose elegida, no otra', async () => {
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null })
    const hook = setup(makeBiometricState({ enrollments: [makeEnrollment('front')] }), 'left')
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready', readyPose: 'left' }))
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(hook.result.current.session.poseStates.left.status).toBe('rejected'))
    expect(hook.result.current.session.currentPose).toBe('left')
  })

  it('no dispara mientras hay un envío en curso; un "listo" de la pose anterior no dispara la pose siguiente', async () => {
    let finish: (value: unknown) => void = () => undefined
    fake.upload.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const hook = setup(makeBiometricState())
    turnOn(hook)

    // El clic manual consume la entrada de la zona (1 llamada) y envía la foto.
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(hook.result.current.session.sending).toBe(true))
    expect(hook.result.current.primary.disabled).toBe(true)
    expect(consumeSpy.calls).toBe(1)

    // Un "listo" que llegara durante el envío (de frente) queda pendiente, sin disparar.
    act(() => setFakeGuide({ status: 'ready', readyPose: 'front' }))
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(consumeSpy.calls).toBe(1)

    // La toma de frente se acepta: se propone la siguiente pose y el "listo" viejo (de frente) ya no vale.
    await act(async () => {
      finish(ACCEPTED)
    })
    await waitFor(() => expect(hook.result.current.session.currentPose).not.toBe('front'))
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(consumeSpy.calls).toBe(1)
  })

  it('el "listo" de una pose que no es la elegida ahora no dispara', async () => {
    const hook = setup(makeBiometricState({ enrollments: [makeEnrollment('front')] }), 'left')
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready', readyPose: 'right' }))
    await act(async () => {})
    expect(fake.upload).not.toHaveBeenCalled()
    expect(consumeSpy.calls).toBe(0)
  })

  it('no re-toma de forma automática una pose ya aceptada; "Tomar otra" sigue siendo manual', async () => {
    fake.upload.mockResolvedValue(ACCEPTED)
    const hook = setup(makeBiometricState({ enrollments: [makeEnrollment('front')] }), 'front')
    turnOn(hook)
    expect(hook.result.current.session.poseStates.front.status).toBe('accepted')
    expect(hook.result.current.primary.label).toBe('Tomar otra')
    expect(hook.result.current.primary.disabled).toBe(false)

    act(() => setFakeGuide({ status: 'ready', readyPose: 'front' }))
    await act(async () => {})
    expect(fake.upload).not.toHaveBeenCalled()
    expect(consumeSpy.calls).toBe(0)

    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
  })

  it('dispara una pose rechazada o pendiente, no una aceptada', async () => {
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null })
    const hook = setup(makeBiometricState({ enrollments: [makeEnrollment('front')] }), 'left')
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready', readyPose: 'left' }))
    await waitFor(() => expect(hook.result.current.session.poseStates.left.status).toBe('rejected'))
    expect(fake.upload).toHaveBeenCalledTimes(1)
    // Rechazada: un nuevo "listo" (tras salir de la zona y volver) vuelve a disparar.
    act(() => setFakeGuide({ readyPose: 'left' }))
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(2))
  })

  it('con una espera de reintento (servicio ocupado) no dispara', async () => {
    fake.upload.mockResolvedValue({ kind: 'error', code: 'busy', status: 429, retryAfterSeconds: 30 })
    const hook = setup(makeBiometricState())
    turnOn(hook)
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(hook.result.current.notice?.text).toMatch(/Puedes reintentar en/))
    expect(hook.result.current.primary.disabled).toBe(true)

    act(() => setFakeGuide({ status: 'ready', readyPose: 'front' }))
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
    // Solo el clic manual consumió: el "listo" durante la espera no disparó nada.
    expect(consumeSpy.calls).toBe(1)
  })

  it('el botón manual sigue funcionando con la guía no disponible', async () => {
    fake.upload.mockResolvedValue(ACCEPTED)
    const hook = setup(makeBiometricState())
    turnOn(hook)
    expect(hook.result.current.guide.status).toBe('unavailable')
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    // El clic manual también consume la entrada (no hay nada que consumir con la guía no disponible: es inocuo).
    expect(consumeSpy.calls).toBe(1)
  })

  it('el clic manual llama a consumeAutoCapture antes de tomar la foto', async () => {
    const order: string[] = []
    fake.upload.mockImplementation(async () => {
      order.push(`upload(consumed=${consumeSpy.calls})`)
      return ACCEPTED
    })
    const hook = setup(makeBiometricState())
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready' }))
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(order).toEqual(['upload(consumed=1)']))
  })
})

describe('useFaceCaptureController: rechazo con dirección', () => {
  it('un wrong_pose con yaw/pitch dice hacia dónde corregir', async () => {
    fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'wrong_pose', detectedPose: 'front', yaw: 0.05, pitch: 0.0 })
    const hook = setup(makeBiometricState({ enrollments: [makeEnrollment('front')] }), 'left')
    turnOn(hook)
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(hook.result.current.notice?.text).toBe('Gira un poco más hacia tu izquierda y toma otra.'))
  })
})

describe('useFaceCaptureController: ángulo del teléfono al capturar', () => {
  it('la toma manual lleva el último ángulo suavizado de la guía', async () => {
    fake.upload.mockResolvedValue(ACCEPTED)
    const hook = setup(makeBiometricState())
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready', getClientPose: () => ({ yaw: 0.1234, pitch: -0.05 }) }))
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    expect(fake.upload).toHaveBeenCalledWith({ yaw: 0.1234, pitch: -0.05 })
  })

  it('la toma automática también lo lleva', async () => {
    fake.upload.mockResolvedValue(ACCEPTED)
    const hook = setup(makeBiometricState())
    turnOn(hook)
    act(() => setFakeGuide({ status: 'ready', readyPose: 'front', getClientPose: () => ({ yaw: 0.02, pitch: 0.1 }) }))
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    expect(fake.upload).toHaveBeenCalledWith({ yaw: 0.02, pitch: 0.1 })
  })

  it('sin valor de la guía no se manda ángulo', async () => {
    fake.upload.mockResolvedValue(ACCEPTED)
    const hook = setup(makeBiometricState())
    turnOn(hook)
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    expect(fake.upload).toHaveBeenCalledWith(null)
  })
})

describe('useFaceCaptureController: diagnóstico', () => {
  it('sin ?faceDebug=1 no hay panel', () => {
    const hook = setup(makeBiometricState())
    expect(hook.result.current.debug).toBeNull()
  })

  it('con ?faceDebug=1 trae lo medido y lo que midió el servidor en la última foto rechazada', async () => {
    window.history.replaceState(null, '', '/?faceDebug=1')
    try {
      fake.upload.mockResolvedValue({ kind: 'rejected', reason: 'wrong_pose', detectedPose: 'other', yaw: 0.31, pitch: -0.12 })
      const hook = setup(makeBiometricState())
      turnOn(hook)
      const phone = { rawYaw: 0.32, rawPitch: -0.12, yaw: 0.3, pitch: -0.1, scalePx: 140, inZone: true, stillDeltaYaw: 0.012, stillDeltaPitch: 0.01, stillMaxDelta: 0.05, still: true, holdRemainingMs: 200 }
      act(() => setFakeGuide({ status: 'ready', debug: phone }))
      expect(hook.result.current.debug?.phone).toEqual(phone)
      act(() => hook.result.current.primary.onClick())
      await waitFor(() => expect(hook.result.current.debug?.server).toEqual({ reason: 'wrong_pose', detectedPose: 'other', yaw: 0.31, pitch: -0.12 }))
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })
})
