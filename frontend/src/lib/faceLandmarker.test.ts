import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeLandmarker {
  detectForVideo: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  delegate: string
  canvas: HTMLCanvasElement
}

const mp = vi.hoisted(() => ({
  imported: 0,
  forVisionTasks: vi.fn(),
  createFromOptions: vi.fn(),
  created: [] as FakeLandmarker[],
  /** Delegates cuya creación debe fallar. */
  failDelegates: new Set<string>(),
  detect: vi.fn(),
}))

vi.mock('@mediapipe/tasks-vision', () => {
  mp.imported += 1
  return {
    FilesetResolver: { forVisionTasks: mp.forVisionTasks },
    FaceLandmarker: { createFromOptions: mp.createFromOptions },
  }
})

import { FaceLandmarkerFailedError, MEDIAPIPE_BASE_PATH, FACE_LANDMARKER_MODEL_PATH, acquireFaceLandmarker, resetFaceLandmarkerForTests } from './faceLandmarker'

const video = document.createElement('video')

beforeEach(() => {
  resetFaceLandmarkerForTests()
  mp.created.length = 0
  mp.failDelegates.clear()
  mp.forVisionTasks.mockReset()
  mp.forVisionTasks.mockResolvedValue({ wasmLoaderPath: 'x', wasmBinaryPath: 'y' })
  mp.detect.mockReset()
  mp.detect.mockReturnValue({ faceLandmarks: [[{ x: 0.5, y: 0.5 }]] })
  mp.createFromOptions.mockReset()
  mp.createFromOptions.mockImplementation(async (_fileset: unknown, options: { baseOptions: { delegate: string }; canvas: HTMLCanvasElement }) => {
    if (mp.failDelegates.has(options.baseOptions.delegate)) throw new Error(`${options.baseOptions.delegate} no disponible`)
    const instance: FakeLandmarker = { detectForVideo: mp.detect, close: vi.fn(), delegate: options.baseOptions.delegate, canvas: options.canvas }
    mp.created.push(instance)
    return instance
  })
})

afterEach(() => {
  resetFaceLandmarkerForTests()
})

describe('acquireFaceLandmarker', () => {
  it('carga MediaPipe de forma diferida, desde rutas propias, con GPU, canvas propio y modo VIDEO', async () => {
    const importedBefore = mp.imported
    const lease = await acquireFaceLandmarker()

    expect(mp.forVisionTasks).toHaveBeenCalledWith(MEDIAPIPE_BASE_PATH)
    expect(MEDIAPIPE_BASE_PATH).toBe('/mediapipe/1.4.0-64184e22')
    expect(FACE_LANDMARKER_MODEL_PATH).toBe('/mediapipe/1.4.0-64184e22/face_landmarker.task')
    const options = mp.createFromOptions.mock.calls[0]?.[1] as { baseOptions: { modelAssetPath: string; delegate: string }; runningMode: string; numFaces: number; canvas: unknown }
    expect(options.baseOptions).toEqual({ modelAssetPath: '/mediapipe/1.4.0-64184e22/face_landmarker.task', delegate: 'GPU' })
    expect(options.runningMode).toBe('VIDEO')
    expect(options.numFaces).toBe(2)
    expect(options.canvas).toBeInstanceOf(HTMLCanvasElement)
    expect(mp.imported).toBeGreaterThanOrEqual(importedBefore)
    lease.release()
  })

  it('si la GPU no se puede crear, cae a CPU', async () => {
    mp.failDelegates.add('GPU')
    const lease = await acquireFaceLandmarker()
    expect(mp.created.map((entry) => entry.delegate)).toEqual(['CPU'])
    expect(lease.detect(video, 100)).toEqual([[{ x: 0.5, y: 0.5 }]])
    lease.release()
  })

  it('si GPU y CPU fallan, rechaza y no deja usuarios colgados', async () => {
    mp.failDelegates.add('GPU').add('CPU')
    await expect(acquireFaceLandmarker()).rejects.toThrow('CPU no disponible')
    mp.failDelegates.clear()
    const lease = await acquireFaceLandmarker()
    expect(lease.detect(video, 1)).not.toBeNull()
    lease.release()
  })

  it('un fallo al cargar el WASM rechaza y se puede reintentar', async () => {
    mp.forVisionTasks.mockRejectedValueOnce(new Error('404'))
    await expect(acquireFaceLandmarker()).rejects.toThrow('404')
    const lease = await acquireFaceLandmarker()
    lease.release()
  })

  it('comparte un solo modelo entre usuarios y lo cierra cuando nadie lo usa', async () => {
    const [a, b] = await Promise.all([acquireFaceLandmarker(), acquireFaceLandmarker()])
    expect(mp.createFromOptions).toHaveBeenCalledTimes(1)
    a.release()
    expect(mp.created[0]?.close).not.toHaveBeenCalled()
    a.release() // idempotente
    expect(mp.created[0]?.close).not.toHaveBeenCalled()
    b.release()
    expect(mp.created[0]?.close).toHaveBeenCalledTimes(1)
    expect(a.detect(video, 5)).toBeNull()
  })

  it('close() que lanza no rompe la liberación', async () => {
    const lease = await acquireFaceLandmarker()
    mp.created[0]?.close.mockImplementation(() => {
      throw new Error('ya no existe')
    })
    expect(() => lease.release()).not.toThrow()
  })

  it('si todos se van mientras carga, el modelo recién creado se cierra', async () => {
    let finish: (value: FakeLandmarker) => void = () => undefined
    mp.createFromOptions.mockImplementationOnce(
      () =>
        new Promise<FakeLandmarker>((resolve) => {
          finish = resolve
        }),
    )
    const pending = acquireFaceLandmarker()
    await vi.waitFor(() => expect(mp.createFromOptions).toHaveBeenCalled())
    resetFaceLandmarkerForTests()
    const late: FakeLandmarker = { detectForVideo: vi.fn(), close: vi.fn(), delegate: 'GPU', canvas: document.createElement('canvas') }
    finish(late)
    await expect(pending).rejects.toBeInstanceOf(FaceLandmarkerFailedError)
    expect(late.close).toHaveBeenCalledTimes(1)
  })

  it('los timestamps son estrictamente crecientes aunque el reloj repita o retroceda', async () => {
    const lease = await acquireFaceLandmarker()
    lease.detect(video, 100)
    lease.detect(video, 100)
    lease.detect(video, 50)
    expect(mp.detect.mock.calls.map((call) => call[1])).toEqual([100, 101, 102])
    lease.release()
  })

  it('al perder el contexto WebGL recrea el modelo y mientras tanto devuelve null', async () => {
    const lease = await acquireFaceLandmarker()
    const first = mp.created[0] as FakeLandmarker
    const event = new Event('webglcontextlost', { cancelable: true })
    first.canvas.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)

    expect(lease.detect(video, 1)).toBeNull()
    await vi.waitFor(() => expect(mp.created).toHaveLength(2))
    expect(first.close).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(lease.detect(video, 2)).not.toBeNull())
    lease.release()
  })

  it('un error de detección recrea el modelo, ahora en CPU', async () => {
    const lease = await acquireFaceLandmarker()
    mp.detect.mockImplementationOnce(() => {
      throw new Error('gl error')
    })
    expect(lease.detect(video, 1)).toBeNull()
    await vi.waitFor(() => expect(mp.created).toHaveLength(2))
    expect(mp.created[1]?.delegate).toBe('CPU')
    await vi.waitFor(() => expect(lease.detect(video, 2)).not.toBeNull())
    lease.release()
  })

  it('tras fallos repetidos de detección se rinde con FaceLandmarkerFailedError', async () => {
    const lease = await acquireFaceLandmarker()
    mp.detect.mockImplementation(() => {
      throw new Error('siempre falla')
    })
    let thrown: unknown = null
    for (let i = 0; i < 12 && !thrown; i += 1) {
      try {
        lease.detect(video, i)
      } catch (failure) {
        thrown = failure
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(thrown).toBeInstanceOf(FaceLandmarkerFailedError)
    lease.release()
  })
})
