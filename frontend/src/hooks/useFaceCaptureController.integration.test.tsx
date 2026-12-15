import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceCameraStatus } from '@/hooks/useFaceCaptureSession'
import type { FaceLandmarkerLease } from '@/lib/faceLandmarker'
import { makeBiometricState } from '@/test/biometricsFixtures'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { useFaceCaptureController } from './useFaceCaptureController'

/**
 * Integración del controlador REAL con la guía REAL (useFacePoseGuide): solo se simulan MediaPipe (el detector),
 * el reloj de animación y la sesión de cámara/envío. Cubre la carrera del "listo" pendiente: un disparo manual
 * consume la entrada de la zona y un "listo" viejo nunca dispara la toma siguiente.
 */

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

const lib = vi.hoisted(() => ({ acquire: vi.fn() }))
vi.mock('@/lib/faceLandmarker', () => ({ acquireFaceLandmarker: lib.acquire }))

/** Malla de 478 puntos con ojos, nariz y comisuras de un rostro de frente (mismas cuentas que el test de la guía). */
function mesh(noseX = 0.5) {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
  points[468] = { x: 0.4, y: 0.4 }
  points[473] = { x: 0.6, y: 0.4 }
  points[4] = { x: noseX, y: 0.50889 }
  points[61] = { x: 0.43, y: 0.62 }
  points[291] = { x: 0.57, y: 0.62 }
  return points
}
/** De frente: dentro de la zona de la pose `front`. */
const IN_ZONE = mesh()
/** Cabeza girada (yaw 0.4): fuera de la zona de `front`. */
const OUT_OF_ZONE = mesh(0.58)

const REJECTED = { kind: 'rejected', reason: 'blurry', detectedPose: null, yaw: null, pitch: null } as const
const ACCEPTED = { kind: 'accepted', enrollment: null, state: null } as const

let queue: Map<number, (time: number) => void>
let nextId: number
let detect: ReturnType<typeof vi.fn>
let video: HTMLVideoElement

/** Avanza un cuadro de animación al instante `time` (ms). */
function frame(time: number): void {
  const pending = [...queue.values()]
  queue.clear()
  act(() => {
    for (const callback of pending) callback(time)
  })
}

function frames(from: number, to: number, step = 100): void {
  for (let time = from; time <= to; time += step) frame(time)
}

function mount() {
  const client = createTestQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useFaceCaptureController(makeBiometricState()), { wrapper })
}

async function turnOnWithGuide(hook: ReturnType<typeof mount>) {
  act(() => hook.result.current.session.start())
  expect(hook.result.current.session.cameraStatus).toBe('live')
  hook.result.current.session.videoRef.current = video
  await act(async () => {
    await Promise.resolve()
  })
  expect(hook.result.current.guide.status).toBe('ready')
}

beforeEach(() => {
  vi.clearAllMocks()
  fake.upload.mockReset()
  fake.cameraAfterStart = undefined
  queue = new Map()
  nextId = 1
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextId++
    queue.set(id, callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    queue.delete(id)
  })
  video = document.createElement('video')
  Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
  Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true })
  Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true })
  detect = vi.fn(() => [IN_ZONE])
  lib.acquire.mockReset()
  lib.acquire.mockResolvedValue({ detect, release: vi.fn() } as unknown as FaceLandmarkerLease)
})

describe('controlador + guía reales: carrera del "listo" pendiente', () => {
  it('con una toma automática normal dispara una vez, tras 500 ms en la zona', async () => {
    fake.upload.mockResolvedValue(REJECTED)
    const hook = mount()
    await turnOnWithGuide(hook)
    // La cabeza está quieta desde el primer cuadro: la quietud (4 cuadros) se cumple antes que los 500 ms.
    frames(0, 400)
    expect(fake.upload).not.toHaveBeenCalled()
    frame(500)
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(hook.result.current.session.poseStates.front.status).toBe('rejected'))
  })

  it('clic manual dentro de la zona + rechazo: no hay segunda toma automática hasta salir 400 ms y volver 500 ms', async () => {
    fake.upload.mockResolvedValue(REJECTED)
    const hook = mount()
    await turnOnWithGuide(hook)

    // La cabeza lleva 300 ms en la zona (falta para los 500 ms) y la persona pulsa "Tomar foto".
    frame(0)
    frame(300)
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(hook.result.current.session.poseStates.front.status).toBe('rejected'))

    // Sigue quieta en la zona mucho más de 500 ms con el botón ya habilitado: no se vuelve a disparar sola.
    frames(400, 4000)
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(hook.result.current.guide.readyPose).toBeNull()

    // Sale de la zona 400 ms (la salida empieza en 4100)...
    detect.mockReturnValue([OUT_OF_ZONE])
    frames(4100, 4500)
    // ...y vuelve: la media móvil tarda unos cuadros en volver al centro (entra a la zona hacia los 4800 ms) y antes de
    // 500 ms dentro no dispara.
    detect.mockReturnValue([IN_ZONE])
    frames(4600, 5200)
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
    // A los 500 ms en la zona, sí.
    frame(5300)
    await waitFor(() => expect(fake.upload).toHaveBeenCalledTimes(2))
  })

  it('salir de la zona menos de 400 ms no re-arma', async () => {
    fake.upload.mockResolvedValue(REJECTED)
    const hook = mount()
    await turnOnWithGuide(hook)
    frame(0)
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(hook.result.current.session.poseStates.front.status).toBe('rejected'))

    detect.mockReturnValue([OUT_OF_ZONE])
    frames(100, 300)
    detect.mockReturnValue([IN_ZONE])
    frames(400, 3000)
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
  })

  it('clic manual + aceptación: la pose siguiente NO se dispara con el "listo" de la anterior', async () => {
    let finish: (value: unknown) => void = () => undefined
    fake.upload.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const hook = mount()
    await turnOnWithGuide(hook)

    frame(0)
    frame(300)
    act(() => hook.result.current.primary.onClick())
    await waitFor(() => expect(hook.result.current.session.sending).toBe(true))

    // Durante el envío la cabeza sigue quieta en la zona (con el código anterior, aquí quedaba un "listo" pendiente).
    frames(400, 2500)
    expect(hook.result.current.guide.readyPose).toBeNull()

    // Se acepta la de frente: la app propone la siguiente pose.
    fake.upload.mockResolvedValue(REJECTED)
    await act(async () => {
      finish(ACCEPTED)
    })
    await waitFor(() => expect(hook.result.current.session.currentPose).not.toBe('front'))

    // La persona sigue de frente (fuera de la zona de la nueva pose): no se toma nada más.
    frames(2600, 5000)
    await act(async () => {})
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(hook.result.current.session.poseStates.front.status).toBe('accepted')
  })
})
