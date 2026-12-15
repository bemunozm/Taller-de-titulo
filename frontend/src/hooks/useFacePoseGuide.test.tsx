import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTO_CAPTURE_HOLD_MS } from '@/helpers/facePose'
import type { FaceCameraStatus } from '@/hooks/useFaceCaptureSession'
import type { FaceLandmarkerLease } from '@/lib/faceLandmarker'
import type { BiometricPose } from '@/types/biometrics'
import { GUIDE_LOAD_TIMEOUT_MS, GUIDE_STALL_MS, useFacePoseGuide } from './useFacePoseGuide'

const lib = vi.hoisted(() => ({ acquire: vi.fn() }))
vi.mock('@/lib/faceLandmarker', () => ({ acquireFaceLandmarker: lib.acquire }))

interface Mesh {
  noseX?: number
  noseY?: number
  eyeSpan?: number
}

/** Malla de 478 puntos con ojos, nariz y comisuras en un rostro de frente (ver cálculo en el test de facePose). */
function mesh({ noseX = 0.5, noseY = 0.50889, eyeSpan = 0.1 }: Mesh = {}) {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
  points[468] = { x: 0.5 - eyeSpan, y: 0.4 }
  points[473] = { x: 0.5 + eyeSpan, y: 0.4 }
  points[4] = { x: noseX, y: noseY }
  points[61] = { x: 0.43, y: 0.62 }
  points[291] = { x: 0.57, y: 0.62 }
  return points
}
const FRONT = mesh()
/** yaw 0.7 (hacia la izquierda de la persona, en la zona 0.45..0.85): la nariz 0.14 hacia la derecha de la imagen con ojos a 0.2 de distancia. */
const LEFT = mesh({ noseX: 0.64 })

type Frame = (time: number) => void
let queue: Map<number, Frame>
let nextId: number
let lease: { detect: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> }
let video: HTMLVideoElement

/** Avanza un cuadro de animación al instante `time`. */
function frame(time: number): void {
  const pending = [...queue.entries()]
  queue.clear()
  act(() => {
    for (const [, callback] of pending) callback(time)
  })
}

interface GuideProps {
  camera: FaceCameraStatus
  pose: BiometricPose
  debug?: boolean | undefined
}

function setup(initial: { camera?: FaceCameraStatus; pose?: BiometricPose; debug?: boolean } = {}) {
  const videoRef = { current: video }
  return renderHook((props: GuideProps) => useFacePoseGuide({ videoRef, cameraStatus: props.camera, pose: props.pose, debug: props.debug }), {
    initialProps: { camera: initial.camera ?? 'live', pose: initial.pose ?? 'front', debug: initial.debug } as GuideProps,
  })
}

async function ready(hook: ReturnType<typeof setup>) {
  await act(async () => {
    await Promise.resolve()
  })
  expect(hook.result.current.status).toBe('ready')
}

beforeEach(() => {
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
  lease = { detect: vi.fn(() => [FRONT]), release: vi.fn() }
  lib.acquire.mockReset()
  lib.acquire.mockResolvedValue(lease as unknown as FaceLandmarkerLease)
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
})

describe('useFacePoseGuide: carga', () => {
  it('no carga MediaPipe hasta que la cámara está en vivo', async () => {
    const hook = setup({ camera: 'idle' })
    await act(async () => {})
    expect(lib.acquire).not.toHaveBeenCalled()
    expect(hook.result.current.status).toBe('loading')

    hook.rerender({ camera: 'starting', pose: 'front' })
    expect(lib.acquire).not.toHaveBeenCalled()
    hook.rerender({ camera: 'live', pose: 'front' })
    expect(lib.acquire).toHaveBeenCalledTimes(1)
    await ready(hook)
  })

  it('con la cámara apagada libera el modelo y deja de detectar', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    expect(lease.detect).toHaveBeenCalledTimes(1)

    hook.rerender({ camera: 'idle', pose: 'front' })
    expect(lease.release).toHaveBeenCalledTimes(1)
    expect(queue.size).toBe(0)
  })

  it('al desmontar libera el modelo y cancela el bucle', async () => {
    const hook = setup()
    await ready(hook)
    hook.unmount()
    expect(lease.release).toHaveBeenCalledTimes(1)
    expect(queue.size).toBe(0)
  })

  it('si la carga falla queda `unavailable` y nunca lanza', async () => {
    lib.acquire.mockRejectedValue(new Error('404 del WASM'))
    const hook = setup()
    await act(async () => {})
    expect(hook.result.current.status).toBe('unavailable')
    expect(hook.result.current.autoCaptureReady).toBe(false)
    expect(queue.size).toBe(0)
  })

  it('si tarda más de 20 s queda `unavailable` y el modelo que llegue tarde se libera', async () => {
    vi.useFakeTimers()
    let resolve: (value: FaceLandmarkerLease) => void = () => undefined
    lib.acquire.mockReturnValue(new Promise<FaceLandmarkerLease>((done) => (resolve = done)))
    const hook = setup()
    act(() => {
      vi.advanceTimersByTime(GUIDE_LOAD_TIMEOUT_MS - 1)
    })
    expect(hook.result.current.status).toBe('loading')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(hook.result.current.status).toBe('unavailable')

    hook.rerender({ camera: 'idle', pose: 'front' })
    await act(async () => {
      resolve(lease as unknown as FaceLandmarkerLease)
      await Promise.resolve()
    })
    expect(lease.release).toHaveBeenCalledTimes(1)
  })
})

describe('useFacePoseGuide: modelo tardío y recreación colgada', () => {
  it('si la carga pasa de 20 s, un modelo que llega después se libera y la guía sigue `unavailable` con la cámara en vivo', async () => {
    vi.useFakeTimers()
    let resolve: (value: FaceLandmarkerLease) => void = () => undefined
    lib.acquire.mockReturnValue(new Promise<FaceLandmarkerLease>((done) => (resolve = done)))
    const hook = setup()
    act(() => {
      vi.advanceTimersByTime(GUIDE_LOAD_TIMEOUT_MS)
    })
    expect(hook.result.current.status).toBe('unavailable')

    await act(async () => {
      resolve(lease as unknown as FaceLandmarkerLease)
      await Promise.resolve()
    })
    expect(lease.release).toHaveBeenCalledTimes(1)
    expect(hook.result.current.status).toBe('unavailable')
    // No se activa sola: ni siquiera arranca el bucle de detección.
    frame(100)
    expect(lease.detect).not.toHaveBeenCalled()
    expect(hook.result.current.autoCaptureReady).toBe(false)

    // Al apagar y volver a encender la cámara se intenta de nuevo.
    lib.acquire.mockResolvedValue(lease as unknown as FaceLandmarkerLease)
    hook.rerender({ camera: 'idle', pose: 'front' })
    hook.rerender({ camera: 'live', pose: 'front' })
    await ready(hook)
  })

  it('si `detect` devuelve null sin parar más de 5 s con la cámara en vivo, la guía pasa a `unavailable`', async () => {
    const hook = setup()
    await ready(hook)
    lease.detect.mockReturnValue(null)
    frame(0)
    frame(2500)
    frame(GUIDE_STALL_MS)
    expect(hook.result.current.status).toBe('ready')
    frame(GUIDE_STALL_MS + 100)
    expect(hook.result.current.status).toBe('unavailable')
    expect(hook.result.current.autoCaptureReady).toBe(false)
    expect(queue.size).toBe(0)
  })

  it('un cuadro con resultado reinicia la cuenta de la recreación', async () => {
    const hook = setup()
    await ready(hook)
    lease.detect.mockReturnValue(null)
    frame(0)
    frame(4000)
    lease.detect.mockReturnValue([FRONT])
    frame(4500)
    lease.detect.mockReturnValue(null)
    frame(5000)
    frame(9000)
    expect(hook.result.current.status).toBe('ready')
    frame(5000 + GUIDE_STALL_MS + 100)
    expect(hook.result.current.status).toBe('unavailable')
  })

  it('con la pestaña oculta no cuenta como recreación colgada', async () => {
    const hook = setup()
    await ready(hook)
    lease.detect.mockReturnValue(null)
    frame(0)
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    frame(2000)
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    frame(60_000)
    expect(hook.result.current.status).toBe('ready')
  })
})

describe('useFacePoseGuide: detección', () => {
  it('limita las detecciones a ~12 por segundo', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    frame(20)
    frame(40)
    expect(lease.detect).toHaveBeenCalledTimes(1)
    frame(100)
    expect(lease.detect).toHaveBeenCalledTimes(2)
    hook.unmount()
  })

  it('la pose pedida de frente con la cabeza de frente está en zona', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    expect(hook.result.current.guidance).toEqual({ status: 'in_target', progress: 1, direction: null })
    expect(hook.result.current.faces).toBe(1)
  })

  it('pidiendo izquierda con la cabeza de frente, falta girar hacia la izquierda', async () => {
    const hook = setup({ pose: 'left' })
    await ready(hook)
    frame(0)
    expect(hook.result.current.guidance).toMatchObject({ status: 'turn_more', direction: 'left' })
    lease.detect.mockReturnValue([LEFT])
    // La media móvil (alpha 0.35) tarda unos cuadros en llegar al yaw medido.
    frame(100)
    expect(hook.result.current.guidance).toMatchObject({ status: 'turn_more' })
    for (let time = 200; time <= 600; time += 100) frame(time)
    expect(hook.result.current.guidance).toMatchObject({ status: 'in_target' })
  })

  it('sin cara: `no_face` tras un instante de gracia; un cuadro perdido no parpadea', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    lease.detect.mockReturnValue([])
    frame(100)
    expect(hook.result.current.guidance.status).toBe('in_target')
    frame(200)
    frame(300)
    frame(400)
    frame(500)
    expect(hook.result.current.guidance.status).toBe('no_face')
    expect(hook.result.current.faces).toBe(0)
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })

  it('con la pestaña oculta no detecta', async () => {
    const hook = setup()
    await ready(hook)
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    frame(0)
    frame(500)
    expect(lease.detect).not.toHaveBeenCalled()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    frame(600)
    expect(lease.detect).toHaveBeenCalledTimes(1)
  })

  it('no detecta mientras el video no tiene cuadros', async () => {
    Object.defineProperty(video, 'readyState', { value: 0, configurable: true })
    const hook = setup()
    await ready(hook)
    frame(0)
    expect(lease.detect).not.toHaveBeenCalled()
  })

  it('un cuadro en que el modelo se está recreando (null) no cambia nada', async () => {
    const hook = setup()
    await ready(hook)
    lease.detect.mockReturnValue(null)
    frame(0)
    expect(hook.result.current.faces).toBe(0)
    expect(hook.result.current.status).toBe('ready')
  })

  it('si la detección lanza (el modelo se rindió) queda `unavailable` y el bucle se detiene', async () => {
    const hook = setup()
    await ready(hook)
    lease.detect.mockImplementation(() => {
      throw new Error('rendido')
    })
    frame(0)
    expect(hook.result.current.status).toBe('unavailable')
    expect(hook.result.current.autoCaptureReady).toBe(false)
    expect(queue.size).toBe(0)
  })

  it('con dos caras no hay disparo automático', async () => {
    lease.detect.mockReturnValue([FRONT, mesh({ eyeSpan: 0.05 })])
    const hook = setup()
    await ready(hook)
    for (let time = 0; time <= 2000; time += 100) frame(time)
    expect(hook.result.current.faces).toBe(2)
    expect(hook.result.current.guidance.status).toBe('in_target')
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })

  it('con la cara muy lejos (escala < 72 px en la imagen enviada) no hay disparo', async () => {
    Object.defineProperty(video, 'videoWidth', { value: 320, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 180, configurable: true })
    const hook = setup()
    await ready(hook)
    for (let time = 0; time <= 2000; time += 100) frame(time)
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })
})

describe('useFacePoseGuide: disparo automático', () => {
  /** Cuadros de la cabeza de frente cada 100 ms; `settle` da margen para que la media móvil vuelva al centro tras un giro. */
  async function holdInZone(from = 0, settle = 0) {
    for (let time = from; time <= from + settle + AUTO_CAPTURE_HOLD_MS + 100; time += 100) frame(time)
  }

  it('queda listo tras 500 ms en la zona y se apaga al consumirlo', async () => {
    const hook = setup()
    await ready(hook)
    for (let time = 0; time <= 400; time += 100) frame(time)
    expect(hook.result.current.autoCaptureReady).toBe(false)
    frame(500)
    expect(hook.result.current.autoCaptureReady).toBe(true)

    act(() => hook.result.current.consumeAutoCapture())
    expect(hook.result.current.autoCaptureReady).toBe(false)
    // Sigue en la zona: no vuelve a quedar listo.
    for (let time = 700; time <= 3000; time += 100) frame(time)
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })

  describe('quietud de la cabeza', () => {
    /** Cabeza de frente con yaw crudo `yaw` (la nariz se mueve en x con ojos a 0.2 de distancia). */
    const yawed = (yaw: number) => mesh({ noseX: 0.5 + yaw * 0.2 })
    const WOBBLE = [0, 0.04, 0.08, 0.04]

    it('en la zona pero moviéndose no queda listo, aunque pasen más de 500 ms', async () => {
      const hook = setup()
      await ready(hook)
      for (let i = 0; i < 14; i += 1) {
        lease.detect.mockReturnValue([yawed(WOBBLE[i % 4] as number)])
        frame(i * 100)
        expect(hook.result.current.guidance.status).toBe('in_target')
        expect(hook.result.current.autoCaptureReady).toBe(false)
      }
    })

    it('al detenerse queda listo en el 4.º cuadro quieto, sin reiniciar los 500 ms; la guía sigue en "in_target"', async () => {
      const hook = setup()
      await ready(hook)
      let time = 0
      for (let i = 0; i < 8; i += 1) {
        lease.detect.mockReturnValue([yawed(WOBBLE[i % 4] as number)])
        frame((time += 100))
      }
      // Último cuadro en movimiento: yaw 0.04 -> la ventana se ensucia hasta que lleguen 4 cuadros iguales.
      lease.detect.mockReturnValue([yawed(0.08)])
      frame((time += 100))
      lease.detect.mockReturnValue([FRONT])
      for (let i = 0; i < 3; i += 1) {
        frame((time += 100))
        expect(hook.result.current.autoCaptureReady).toBe(false)
        expect(hook.result.current.guidance.status).toBe('in_target')
      }
      frame((time += 100))
      expect(hook.result.current.autoCaptureReady).toBe(true)
    })

    it('el panel de diagnóstico trae la variación de quietud y el límite', async () => {
      const hook = setup({ debug: true })
      await ready(hook)
      for (let i = 0; i < 4; i += 1) {
        lease.detect.mockReturnValue([yawed(WOBBLE[i] as number)])
        frame(i * 100)
      }
      expect(hook.result.current.debug).toMatchObject({ stillMaxDelta: 0.05, still: false })
      expect(hook.result.current.debug?.stillDeltaYaw).toBeCloseTo(0.08, 2)
      expect(hook.result.current.debug?.stillDeltaPitch).toBeCloseTo(0, 2)
      lease.detect.mockReturnValue([FRONT])
      for (let i = 4; i < 8; i += 1) frame(i * 100)
      expect(hook.result.current.debug).toMatchObject({ still: true, stillDeltaYaw: 0, stillDeltaPitch: 0 })
    })
  })

  it('tras consumir, sale de la zona 400 ms o más, vuelve y vuelve a quedar listo', async () => {
    const hook = setup()
    await ready(hook)
    await holdInZone()
    expect(hook.result.current.autoCaptureReady).toBe(true)
    act(() => hook.result.current.consumeAutoCapture())

    lease.detect.mockReturnValue([LEFT])
    for (let time = 800; time <= 1400; time += 100) frame(time)
    lease.detect.mockReturnValue([FRONT])
    await holdInZone(1500, 500)
    expect(hook.result.current.autoCaptureReady).toBe(true)
  })

  it('tope de 3 tomas automáticas por pose en una sesión de cámara', async () => {
    const hook = setup()
    await ready(hook)
    let time = 0
    for (let shot = 0; shot < 3; shot += 1) {
      lease.detect.mockReturnValue([LEFT])
      for (let i = 0; i < 8; i += 1) frame((time += 100))
      lease.detect.mockReturnValue([FRONT])
      for (let i = 0; i < 14; i += 1) frame((time += 100))
      expect(hook.result.current.autoCaptureReady).toBe(true)
      act(() => hook.result.current.consumeAutoCapture())
    }
    lease.detect.mockReturnValue([LEFT])
    for (let i = 0; i < 8; i += 1) frame((time += 100))
    lease.detect.mockReturnValue([FRONT])
    for (let i = 0; i < 14; i += 1) frame((time += 100))
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })

  it('cambiar de pose descarta un "listo" de la pose anterior', async () => {
    const hook = setup()
    await ready(hook)
    await holdInZone()
    expect(hook.result.current.autoCaptureReady).toBe(true)
    hook.rerender({ camera: 'live', pose: 'left' })
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })

  it('el tope de 3 tomas por pose dura lo que dura el componente: apagar y encender la cámara no lo reinicia', async () => {
    const hook = setup()
    await ready(hook)
    let time = 0
    for (let shot = 0; shot < 3; shot += 1) {
      lease.detect.mockReturnValue([LEFT])
      for (let i = 0; i < 8; i += 1) frame((time += 100))
      lease.detect.mockReturnValue([FRONT])
      for (let i = 0; i < 14; i += 1) frame((time += 100))
      expect(hook.result.current.autoCaptureReady).toBe(true)
      act(() => hook.result.current.consumeAutoCapture())
    }
    hook.rerender({ camera: 'idle', pose: 'front' })
    hook.rerender({ camera: 'live', pose: 'front' })
    await ready(hook)
    lease.detect.mockReturnValue([FRONT])
    for (let i = 0; i < 20; i += 1) frame((time += 100))
    expect(hook.result.current.autoCaptureReady).toBe(false)
  })

  it('apagar y encender la cámara sí vuelve a armar la entrada (pose con tope libre)', async () => {
    const hook = setup()
    await ready(hook)
    await holdInZone()
    act(() => hook.result.current.consumeAutoCapture())
    hook.rerender({ camera: 'idle', pose: 'front' })
    hook.rerender({ camera: 'live', pose: 'front' })
    await ready(hook)
    await holdInZone(5000)
    expect(hook.result.current.autoCaptureReady).toBe(true)
  })

  it('`readyPose` es la pose para la que se cumplió la zona; cambiar de pose lo descarta', async () => {
    const hook = setup()
    await ready(hook)
    expect(hook.result.current.readyPose).toBeNull()
    await holdInZone()
    expect(hook.result.current.readyPose).toBe('front')
    expect(hook.result.current.autoCaptureReady).toBe(true)
    hook.rerender({ camera: 'live', pose: 'left' })
    expect(hook.result.current.readyPose).toBeNull()
  })

  it('un clic manual (consumeAutoCapture) con la cabeza ya en la zona exige salir 400 ms y volver 500 ms', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    frame(300)
    expect(hook.result.current.readyPose).toBeNull()
    act(() => hook.result.current.consumeAutoCapture())
    for (let time = 400; time <= 3000; time += 100) frame(time)
    expect(hook.result.current.readyPose).toBeNull()

    lease.detect.mockReturnValue([LEFT])
    for (let time = 3100; time <= 3500; time += 100) frame(time)
    lease.detect.mockReturnValue([FRONT])
    // La media móvil vuelve al centro hacia los 4000 ms; desde ahí cuentan los 500 ms de la zona.
    for (let time = 3600; time <= 4400; time += 100) frame(time)
    expect(hook.result.current.readyPose).toBeNull()
    frame(4500)
    expect(hook.result.current.readyPose).toBe('front')
  })
})

describe('useFacePoseGuide: suavizado, histéresis y tolerancia', () => {
  /** Cabeza con yaw 0.4 menos `dx`: la nariz se mueve en x con ojos a 0.2 de distancia (yaw = dx / 0.2). */
  const yawed = (yaw: number) => mesh({ noseX: 0.5 + yaw * 0.2 })

  it('la media móvil atenúa un cuadro con temblor: un salto único no saca de la zona', async () => {
    const hook = setup({ pose: 'left' })
    await ready(hook)
    lease.detect.mockReturnValue([LEFT])
    for (let time = 0; time <= 600; time += 100) frame(time)
    expect(hook.result.current.guidance.status).toBe('in_target')
    lease.detect.mockReturnValue([yawed(0.1)])
    frame(700)
    // Crudo 0.1 pero suavizado ~0.49: sigue dentro en vez de pasar a "gira más".
    expect(hook.result.current.guidance.status).toBe('in_target')
  })

  it('con ruido de ±0.04 alrededor del borde de la zona el estado no parpadea', async () => {
    const hook = setup({ pose: 'left' })
    await ready(hook)
    lease.detect.mockReturnValue([LEFT])
    for (let time = 0; time <= 600; time += 100) frame(time)
    const seen = new Set<string>()
    for (let i = 0; i < 30; i += 1) {
      lease.detect.mockReturnValue([yawed(0.45 + (i % 2 === 0 ? 0.04 : -0.04))])
      frame(700 + i * 100)
      seen.add(hook.result.current.guidance.status)
    }
    expect([...seen]).toEqual(['in_target'])
  })

  it('una salida breve (<= 250 ms) de la zona no reinicia la cuenta del disparo', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    frame(100)
    frame(200)
    // Dos cuadros sin cara (200 ms): se pausa.
    lease.detect.mockReturnValue([])
    frame(300)
    frame(400)
    lease.detect.mockReturnValue([FRONT])
    frame(500)
    frame(600)
    frame(700)
    expect(hook.result.current.autoCaptureReady).toBe(false)
    frame(800)
    frame(900)
    expect(hook.result.current.autoCaptureReady).toBe(true)
  })

  it('una salida larga (> 250 ms) sí reinicia la cuenta', async () => {
    const hook = setup()
    await ready(hook)
    frame(0)
    frame(100)
    frame(200)
    frame(300)
    frame(400)
    lease.detect.mockReturnValue([])
    for (let time = 500; time <= 900; time += 100) frame(time)
    lease.detect.mockReturnValue([FRONT])
    for (let time = 1000; time <= 1400; time += 100) frame(time)
    expect(hook.result.current.autoCaptureReady).toBe(false)
    frame(1500)
    expect(hook.result.current.autoCaptureReady).toBe(true)
  })

  it('getClientPose entrega el último valor CRUDO y es null sin cara o con la cámara apagada', async () => {
    const hook = setup({ pose: 'left', debug: true })
    await ready(hook)
    expect(hook.result.current.getClientPose()).toBeNull()
    frame(0)
    const first = hook.result.current.getClientPose()
    expect(first?.yaw).toBeCloseTo(0, 1)
    lease.detect.mockReturnValue([LEFT])
    frame(100)
    const second = hook.result.current.getClientPose()
    // Crudo: el 0.7 medido en el último cuadro, no el suavizado (0.35 * 0.7 desde 0) con que se guía la zona.
    expect(second?.yaw).toBeCloseTo(0.7, 2)
    expect(hook.result.current.debug?.yaw).toBeCloseTo(0.245, 2)
    lease.detect.mockReturnValue([])
    frame(200)
    expect(hook.result.current.getClientPose()).toBeNull()
    lease.detect.mockReturnValue([LEFT])
    frame(300)
    expect(hook.result.current.getClientPose()?.yaw).toBeCloseTo(0.7, 2)
    hook.rerender({ camera: 'idle', pose: 'left' })
    expect(hook.result.current.getClientPose()).toBeNull()
  })

  it('getClientPose mantiene la misma identidad entre renders', async () => {
    const hook = setup()
    await ready(hook)
    const first = hook.result.current.getClientPose
    hook.rerender({ camera: 'live', pose: 'front' })
    expect(hook.result.current.getClientPose).toBe(first)
  })
})

describe('useFacePoseGuide: diagnóstico', () => {
  it('solo reúne yaw, pitch y escala con `debug`', async () => {
    const plain = setup()
    await ready(plain)
    frame(0)
    expect(plain.result.current.debug).toBeNull()
    plain.unmount()

    const hook = setup({ debug: true })
    await ready(hook)
    frame(0)
    const debug = hook.result.current.debug
    expect(debug?.yaw).toBeCloseTo(0, 1)
    expect(debug?.pitch).toBeCloseTo(0, 1)
    expect(debug?.scalePx).toBeGreaterThan(200)
  })

  it('trae el crudo y el suavizado, la zona con histéresis y lo que falta para el disparo', async () => {
    const hook = setup({ debug: true, pose: 'left' })
    await ready(hook)
    frame(0)
    expect(hook.result.current.debug).toMatchObject({ rawYaw: 0, inZone: false, holdRemainingMs: null })
    lease.detect.mockReturnValue([LEFT])
    frame(100)
    const early = hook.result.current.debug
    expect(early?.rawYaw).toBeCloseTo(0.7, 2)
    expect(early?.yaw).toBeCloseTo(0.245, 2)
    for (let time = 200; time <= 700; time += 100) frame(time)
    const settled = hook.result.current.debug
    expect(settled?.inZone).toBe(true)
    expect(settled?.holdRemainingMs).toBeGreaterThan(0)
    expect(settled?.holdRemainingMs).toBeLessThanOrEqual(AUTO_CAPTURE_HOLD_MS)
  })
})
