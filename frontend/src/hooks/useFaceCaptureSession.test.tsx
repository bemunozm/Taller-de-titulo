import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { MutableRefObject, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBiometricStateWire } from '@/test/biometricsFixtures'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { BIOMETRIC_STATE_KEY } from './useBiometrics'
import { useFaceCaptureSession } from './useFaceCaptureSession'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })
const domError = (name: string) => Object.assign(new Error(name), { name })

function fakeStream() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
  return { tracks, stream: { getTracks: () => tracks } as unknown as MediaStream }
}

function stubMediaDevices(getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | undefined) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: getUserMedia ? { getUserMedia } : undefined })
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

function makeVideo(width = 1920, height = 1080) {
  const video = document.createElement('video')
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: width })
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: height })
  return video
}

function mount(options: Parameters<typeof useFaceCaptureSession>[0] = {}, video: HTMLVideoElement = makeVideo()) {
  const client: QueryClient = createTestQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const hook = renderHook(() => useFaceCaptureSession(options), { wrapper })
  ;(hook.result.current.videoRef as MutableRefObject<HTMLVideoElement | null>).current = video
  return { ...hook, client, video }
}

async function startLive(hook: ReturnType<typeof mount>) {
  act(() => hook.result.current.start())
  await waitFor(() => expect(hook.result.current.cameraStatus).toBe('live'))
}

const drawImage = vi.fn()
const flips = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  drawImage.mockReset()
  flips.mockReset()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
    ({ drawImage, scale: flips, translate: flips, setTransform: flips, transform: flips, rotate: flips }) as unknown as CanvasRenderingContext2D) as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback: BlobCallback) {
    callback(new Blob([new Uint8Array(500)], { type: 'image/jpeg' }))
  })
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

afterEach(() => {
  vi.restoreAllMocks()
  stubMediaDevices(undefined)
})

describe('cámara', () => {
  it('no pide la cámara al montar', () => {
    const getUserMedia = vi.fn()
    stubMediaDevices(getUserMedia)
    const { result } = mount()

    expect(getUserMedia).not.toHaveBeenCalled()
    expect(result.current.cameraStatus).toBe('idle')
    expect(result.current.mirrored).toBe(true)
    expect(result.current.videoSize).toBeNull()
  })

  it('start() la pide con la resolución deseada, conecta el stream al video y expone su tamaño real', async () => {
    const { stream } = fakeStream()
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    stubMediaDevices(getUserMedia)
    const hook = mount()

    await startLive(hook)

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } })
    expect(hook.video.srcObject).toBe(stream)
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(hook.result.current.videoSize).toEqual({ width: 1920, height: 1080 }))
  })

  it('permiso denegado', async () => {
    stubMediaDevices(vi.fn().mockRejectedValue(domError('NotAllowedError')))
    const { result } = mount()
    act(() => result.current.start())
    await waitFor(() => expect(result.current.cameraStatus).toBe('denied'))
  })

  it('sin cámara: el equipo no tiene o el navegador no expone mediaDevices', async () => {
    stubMediaDevices(vi.fn().mockRejectedValue(domError('NotFoundError')))
    const first = mount()
    act(() => first.result.current.start())
    await waitFor(() => expect(first.result.current.cameraStatus).toBe('unavailable'))

    stubMediaDevices(undefined)
    const second = mount()
    act(() => second.result.current.start())
    expect(second.result.current.cameraStatus).toBe('unavailable')
  })

  it('cámara ocupada y fallo al arrancar son estados distintos', async () => {
    stubMediaDevices(vi.fn().mockRejectedValue(domError('NotReadableError')))
    const busy = mount()
    act(() => busy.result.current.start())
    await waitFor(() => expect(busy.result.current.cameraStatus).toBe('busy'))

    stubMediaDevices(vi.fn().mockRejectedValue(domError('WeirdError')))
    const broken = mount()
    act(() => broken.result.current.start())
    await waitFor(() => expect(broken.result.current.cameraStatus).toBe('error'))
  })

  it('stop() apaga todas las pistas y deja la cámara en idle', async () => {
    const { stream, tracks } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    const hook = mount()
    await startLive(hook)

    act(() => hook.result.current.stop())

    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
    expect(hook.result.current.cameraStatus).toBe('idle')
    expect(hook.video.srcObject).toBeNull()
  })

  it('apaga las pistas al desmontar', async () => {
    const { stream, tracks } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    const hook = mount()
    await startLive(hook)

    hook.unmount()

    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
  })

  it('apaga las pistas cuando la pestaña pasa a oculta', async () => {
    const { stream, tracks } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    const hook = mount()
    await startLive(hook)

    act(() => setHidden(true))

    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
    expect(hook.result.current.cameraStatus).toBe('idle')
  })

  it('ocultar la pestaña no borra un permiso denegado', async () => {
    stubMediaDevices(vi.fn().mockRejectedValue(domError('NotAllowedError')))
    const { result } = mount()
    act(() => result.current.start())
    await waitFor(() => expect(result.current.cameraStatus).toBe('denied'))

    act(() => setHidden(true))

    expect(result.current.cameraStatus).toBe('denied')
  })

  it('una respuesta tardía de la cámara tras stop() se descarta y apaga su stream', async () => {
    const { stream, tracks } = fakeStream()
    let resolve!: (value: MediaStream) => void
    stubMediaDevices(vi.fn().mockReturnValue(new Promise<MediaStream>((r) => (resolve = r))))
    const { result } = mount()

    act(() => result.current.start())
    expect(result.current.cameraStatus).toBe('starting')
    act(() => result.current.stop())
    await act(async () => resolve(stream))

    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
    expect(result.current.cameraStatus).toBe('idle')
  })

  it('si play() falla, la cámara se apaga y queda en error', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(domError('NotAllowedError'))
    const { stream, tracks } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    const { result } = mount()

    act(() => result.current.start())

    await waitFor(() => expect(result.current.cameraStatus).toBe('error'))
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
  })
})

describe('captura', () => {
  const enrollment = { id: 'e1', pose: 'front', quality: 0.9, createdAt: '2026-12-10T10:00:00Z' }

  async function liveSession(options: Parameters<typeof useFaceCaptureSession>[0] = {}, video?: HTMLVideoElement) {
    const { stream } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    const hook = mount(options, video ?? makeVideo())
    await startLive(hook)
    return hook
  }

  it('sin cámara encendida no hace nada', async () => {
    stubMediaDevices(vi.fn())
    const { result } = mount()
    let outcome: unknown = 'sin llamar'
    await act(async () => {
      outcome = await result.current.capture('front')
    })
    expect(outcome).toBeNull()
    expect(apiMock.post).not.toHaveBeenCalled()
  })

  it('con el ángulo del teléfono manda clientYaw y clientPitch con 4 decimales; sin él, nada más que file y pose', async () => {
    const hook = await liveSession()
    apiMock.post.mockResolvedValue({ data: { accepted: true, enrollment, state: makeBiometricStateWire({ enrollments: [enrollment] }) } })

    await act(async () => {
      await hook.result.current.capture('front', { yaw: 0.123456, pitch: -0.0123 })
    })
    const withAngle = apiMock.post.mock.calls[0][1] as FormData
    expect(withAngle.get('clientYaw')).toBe('0.1235')
    expect(withAngle.get('clientPitch')).toBe('-0.0123')
    expect([...withAngle.keys()].sort()).toEqual(['clientPitch', 'clientYaw', 'file', 'pose'])

    await act(async () => {
      await hook.result.current.capture('front', null)
    })
    const without = apiMock.post.mock.calls[1][1] as FormData
    expect([...without.keys()].sort()).toEqual(['file', 'pose'])
  })

  it('envía un JPEG sin espejar, con el lado mayor acotado a 1280, y actualiza la caché con el estado del servidor', async () => {
    const hook = await liveSession()
    const state = makeBiometricStateWire({ enrollments: [enrollment] })
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment, state } })

    let outcome: unknown
    await act(async () => {
      outcome = await hook.result.current.capture('front')
    })

    expect(drawImage).toHaveBeenCalledWith(hook.video, 0, 0, 1280, 720)
    expect(flips).not.toHaveBeenCalled()
    const [url, body] = apiMock.post.mock.calls[0] as [string, FormData]
    expect(url).toBe('/biometrics/me/enrollments')
    expect(body.get('pose')).toBe('front')
    const file = body.get('file') as File
    expect(file.type).toBe('image/jpeg')
    expect(file.size).toBe(500)
    expect(outcome).toMatchObject({ kind: 'accepted' })
    expect(hook.result.current.poseStates.front).toEqual({ status: 'accepted' })
    expect(hook.result.current.sending).toBe(false)
    expect(hook.result.current.error).toBeNull()
    expect(hook.client.getQueryData(BIOMETRIC_STATE_KEY)).toMatchObject({ enrollments: [{ id: 'e1', pose: 'front' }] })
    // La cámara sigue encendida para la próxima pose.
    expect(hook.result.current.cameraStatus).toBe('live')
  })

  it('un video chico no se agranda', async () => {
    const hook = await liveSession({}, makeVideo(640, 480))
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire() } })
    await act(async () => {
      await hook.result.current.capture('front')
    })
    expect(drawImage).toHaveBeenCalledWith(hook.video, 0, 0, 640, 480)
  })

  it('un rechazo deja la pose como rejected con su motivo y se repite sin reiniciar la cámara', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(fakeStream().stream)
    stubMediaDevices(getUserMedia)
    const hook = mount()
    await startLive(hook)
    apiMock.post
      .mockRejectedValueOnce(http(422, { accepted: false, reason: 'wrong_pose', detectedPose: 'left' }))
      .mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire({ enrollments: [enrollment] }) } })

    await act(async () => {
      await hook.result.current.capture('front')
    })

    expect(hook.result.current.poseStates.front).toEqual({ status: 'rejected', reason: 'wrong_pose', detectedPose: 'left', yaw: null, pitch: null })
    expect(hook.result.current.error).toBeNull()
    expect(hook.client.getQueryData(BIOMETRIC_STATE_KEY)).toBeUndefined()

    await act(async () => {
      await hook.result.current.capture('front')
    })

    expect(hook.result.current.poseStates.front).toEqual({ status: 'accepted' })
    expect(apiMock.post).toHaveBeenCalledTimes(2)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })

  it('un fallo del intento queda en `error` y la pose vuelve a pendiente', async () => {
    const hook = await liveSession({ accepted: ['front'] })
    apiMock.post.mockRejectedValueOnce(http(409, { code: 'ENROLLMENT_LIMIT' }))

    await act(async () => {
      await hook.result.current.capture('left')
    })

    expect(hook.result.current.error).toBe('limit')
    expect(hook.result.current.poseStates.left).toEqual({ status: 'pending' })
  })

  it('la pose actual es la de por defecto y se puede cambiar', async () => {
    const hook = await liveSession({ initialPose: 'left', accepted: ['front'] })
    expect(hook.result.current.currentPose).toBe('left')
    act(() => hook.result.current.selectPose('up'))
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire() } })

    await act(async () => {
      await hook.result.current.capture()
    })

    expect((apiMock.post.mock.calls[0] as [string, FormData])[1].get('pose')).toBe('up')
  })

  it('sin la toma de frente aceptada no envía otra pose: error front_required sin llamar a la red', async () => {
    const hook = await liveSession()

    let outcome: unknown
    await act(async () => {
      outcome = await hook.result.current.capture('left')
    })

    expect(outcome).toEqual({ kind: 'error', code: 'front_required', status: null, retryAfterSeconds: null })
    expect(apiMock.post).not.toHaveBeenCalled()
    expect(hook.result.current.error).toBe('front_required')
    expect(hook.result.current.poseStates.left).toEqual({ status: 'pending' })
    expect(hook.result.current.sending).toBe(false)
  })

  it('la toma de frente rechazada tampoco habilita las demás; una vez aceptada en la sesión, sí', async () => {
    const hook = await liveSession()
    apiMock.post
      .mockRejectedValueOnce(http(422, { accepted: false, reason: 'blurry', detectedPose: null }))
      .mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire({ enrollments: [enrollment] }) } })
      .mockResolvedValueOnce({ data: { accepted: true, enrollment: { ...enrollment, id: 'e2', pose: 'left' }, state: makeBiometricStateWire() } })

    await act(async () => {
      await hook.result.current.capture('front')
    })
    await act(async () => {
      expect(await hook.result.current.capture('left')).toMatchObject({ code: 'front_required' })
    })
    expect(apiMock.post).toHaveBeenCalledTimes(1)

    await act(async () => {
      await hook.result.current.capture('front')
    })
    await act(async () => {
      expect(await hook.result.current.capture('left')).toMatchObject({ kind: 'accepted' })
    })
    expect(apiMock.post).toHaveBeenCalledTimes(3)
    expect(hook.result.current.error).toBeNull()
  })

  it('la toma de frente repetida con el frente ya aceptado por el servidor se envía normal', async () => {
    const hook = await liveSession({ accepted: ['front'] })
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire() } })
    await act(async () => {
      expect(await hook.result.current.capture('front')).toMatchObject({ kind: 'accepted' })
    })
  })

  it.each([
    ['FACE_BUSY', 'busy'],
    ['FACE_IN_PROGRESS', 'in_progress'],
  ] as const)('429 %s deja la pose pendiente (no rechazada) con el error reintentable y los segundos expuestos', async (serverCode, code) => {
    const hook = await liveSession({ accepted: ['front'] })
    apiMock.post.mockRejectedValueOnce(http(429, { code: serverCode, retryAfterSeconds: 5 }))

    let outcome: unknown
    await act(async () => {
      outcome = await hook.result.current.capture('left')
    })

    expect(outcome).toEqual({ kind: 'error', code, status: 429, retryAfterSeconds: 5 })
    expect(hook.result.current.poseStates.left).toEqual({ status: 'pending' })
    expect(hook.result.current.error).toBe(code)
    expect(hook.result.current.retryAfterSeconds).toBe(5)
    expect(hook.result.current.sending).toBe(false)
    // Sin reintento automático: una sola llamada, aunque pase el tiempo.
    expect(apiMock.post).toHaveBeenCalledTimes(1)

    // La pantalla decide reintentar: el error se limpia al empezar el nuevo envío.
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment: { ...enrollment, pose: 'left' }, state: makeBiometricStateWire() } })
    await act(async () => {
      await hook.result.current.capture('left')
    })
    expect(hook.result.current.error).toBeNull()
    expect(hook.result.current.retryAfterSeconds).toBeNull()
    expect(hook.result.current.poseStates.left).toEqual({ status: 'accepted' })
  })

  it('un 429 por límite de intentos sigue siendo rate_limited, sin segundos', async () => {
    const hook = await liveSession({ accepted: ['front'] })
    apiMock.post.mockRejectedValueOnce(http(429, {}))
    await act(async () => {
      await hook.result.current.capture('left')
    })
    expect(hook.result.current.error).toBe('rate_limited')
    expect(hook.result.current.retryAfterSeconds).toBeNull()
  })

  it('una toma que ya estaba aceptada sigue aceptada si el reintento queda ocupado', async () => {
    const hook = await liveSession({ accepted: ['front', 'left'] })
    apiMock.post.mockRejectedValueOnce(http(429, { code: 'FACE_BUSY', retryAfterSeconds: 2 }))
    await act(async () => {
      await hook.result.current.capture('left')
    })
    expect(hook.result.current.poseStates.left).toEqual({ status: 'accepted' })
    expect(hook.result.current.error).toBe('busy')
  })

  it('un 422 different_person deja la pose rechazada con ese motivo', async () => {
    const hook = await liveSession({ accepted: ['front'] })
    apiMock.post.mockRejectedValueOnce(http(422, { accepted: false, reason: 'different_person', detectedPose: null }))
    await act(async () => {
      await hook.result.current.capture('left')
    })
    expect(hook.result.current.poseStates.left).toEqual({ status: 'rejected', reason: 'different_person', detectedPose: null, yaw: null, pitch: null })
  })

  it('las poses que el servidor ya tiene arrancan como accepted', async () => {
    const { result } = mount({ accepted: ['front', 'left'] })
    expect(result.current.poseStates.front).toEqual({ status: 'accepted' })
    expect(result.current.poseStates.left).toEqual({ status: 'accepted' })
    expect(result.current.poseStates.right).toEqual({ status: 'pending' })
  })

  it('un solo envío a la vez: la segunda llamada no hace nada', async () => {
    const hook = await liveSession()
    let finish!: (value: unknown) => void
    apiMock.post.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))

    let first!: Promise<unknown>
    let second: unknown = 'sin llamar'
    await act(async () => {
      first = hook.result.current.capture('front')
      await Promise.resolve()
      second = await hook.result.current.capture('left')
    })

    expect(second).toBeNull()
    expect(hook.result.current.sending).toBe(true)
    expect(hook.result.current.poseStates.front).toEqual({ status: 'sending' })
    expect(apiMock.post).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish({ data: { accepted: true, enrollment, state: makeBiometricStateWire() } })
      await first
    })
    expect(hook.result.current.sending).toBe(false)
  })

  it('al desmontar cancela el envío en curso y no toca el estado', async () => {
    const hook = await liveSession()
    let signal: AbortSignal | undefined
    apiMock.post.mockImplementationOnce(
      (_url: string, _body: unknown, config: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = config.signal
          config.signal.addEventListener('abort', () => reject(Object.assign(new Error('canceled'), { __CANCEL__: true })))
        }),
    )
    const invalidate = vi.spyOn(hook.client, 'invalidateQueries')

    let pending!: Promise<unknown>
    await act(async () => {
      pending = hook.result.current.capture('front')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(signal?.aborted).toBe(false)

    hook.unmount()

    expect(signal?.aborted).toBe(true)
    await expect(pending).resolves.toBeNull()
    // El servidor pudo haber guardado la pose: se marca el estado para releerlo.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: BIOMETRIC_STATE_KEY })
    expect(hook.client.getQueryData(BIOMETRIC_STATE_KEY)).toBeUndefined()
  })

  it('una respuesta tardía tras reset() se ignora: no pisa la caché ni el estado de las poses', async () => {
    const hook = await liveSession()
    let finish!: (value: unknown) => void
    apiMock.post.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const invalidate = vi.spyOn(hook.client, 'invalidateQueries')

    let pending!: Promise<unknown>
    await act(async () => {
      pending = hook.result.current.capture('front')
      await Promise.resolve()
    })
    act(() => hook.result.current.reset())
    expect(hook.result.current.sending).toBe(false)
    expect(hook.result.current.poseStates.front).toEqual({ status: 'pending' })

    await act(async () => {
      finish({ data: { accepted: true, enrollment, state: makeBiometricStateWire({ enrollments: [enrollment] }) } })
      await expect(pending).resolves.toBeNull()
    })

    expect(hook.result.current.poseStates.front).toEqual({ status: 'pending' })
    expect(hook.client.getQueryData(BIOMETRIC_STATE_KEY)).toBeUndefined()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: BIOMETRIC_STATE_KEY })
  })

  it('tras un reset se puede volver a enviar', async () => {
    const hook = await liveSession()
    apiMock.post.mockReturnValueOnce(new Promise(() => undefined))
    await act(async () => {
      void hook.result.current.capture('front')
      await Promise.resolve()
    })
    act(() => hook.result.current.reset())
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire() } })

    await act(async () => {
      await hook.result.current.capture('front')
    })

    expect(hook.result.current.poseStates.front).toEqual({ status: 'accepted' })
  })
})
