import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyCameraFailure, isCameraBusyError } from './cameraFailure'
import { FACE_SERVER_MAX_PIXELS, FACE_SERVER_MAX_SIDE_PX, FACE_UPLOAD_MAX_BYTES } from '@/types/biometrics'
import { FACE_MAX_SIDE, encodeFrameAsJpeg, scaleToFit } from './faceFrame'

describe('scaleToFit', () => {
  it('reduce para que el lado mayor no pase de 1280 conservando la proporción', () => {
    expect(scaleToFit(1920, 1080)).toEqual({ width: 1280, height: 720 })
    expect(scaleToFit(1080, 1920)).toEqual({ width: 720, height: 1280 })
  })

  it.each([
    [4000, 3000],
    [3000, 4000],
    [8000, 6000],
    [12000, 12000],
  ])('un cuadro de %i x %i queda bajo los topes del servidor (4096 px por lado, 8.000.000 px en total)', (width, height) => {
    const size = scaleToFit(width, height)
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(FACE_SERVER_MAX_SIDE_PX)
    expect(size.width * size.height).toBeLessThanOrEqual(FACE_SERVER_MAX_PIXELS)
    expect(Math.max(size.width, size.height)).toBe(FACE_MAX_SIDE)
  })

  it('el lado mayor por defecto deja mucho margen bajo los topes del servidor', () => {
    expect(FACE_MAX_SIDE).toBeLessThanOrEqual(FACE_SERVER_MAX_SIDE_PX)
    expect(FACE_MAX_SIDE * FACE_MAX_SIDE).toBeLessThanOrEqual(FACE_SERVER_MAX_PIXELS)
  })

  it('no agranda', () => {
    expect(scaleToFit(640, 480)).toEqual({ width: 640, height: 480 })
    expect(scaleToFit(FACE_MAX_SIDE, 720)).toEqual({ width: 1280, height: 720 })
  })
})

describe('encodeFrameAsJpeg', () => {
  const drawImage = vi.fn()
  const flips = vi.fn()
  let sizes: number[]
  let contextSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    drawImage.mockReset()
    flips.mockReset()
    sizes = []
    contextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
      return { drawImage, scale: flips, translate: flips, setTransform: flips, transform: flips, rotate: flips } as unknown as CanvasRenderingContext2D
    }) as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback, _type?: string, quality?: unknown) {
      const bytes = sizes.shift() ?? 1000
      callback(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
      void quality
    })
  })

  afterEach(() => vi.restoreAllMocks())

  it('dibuja sin voltear, reducido, y exporta JPEG', async () => {
    const source = document.createElement('video')
    const blob = await encodeFrameAsJpeg(source, 1920, 1080)

    expect(blob?.type).toBe('image/jpeg')
    expect(drawImage).toHaveBeenCalledWith(source, 0, 0, 1280, 720)
    expect(flips).not.toHaveBeenCalled()
  })

  it.each([
    [4000, 3000, 1280, 960],
    [3000, 4000, 960, 1280],
  ])('una entrada grande de %i x %i se dibuja a %i x %i y nunca supera los topes del servidor, ni al reducir por peso', async (width, height, drawnWidth, drawnHeight) => {
    const source = document.createElement('video')
    const blob = await encodeFrameAsJpeg(source, width, height)

    expect(blob).not.toBeNull()
    expect(drawImage).toHaveBeenCalledWith(source, 0, 0, drawnWidth, drawnHeight)
    expect(blob!.size).toBeLessThan(FACE_UPLOAD_MAX_BYTES)

    // Incluso si el JPEG pesa de más y se reduce varias veces, cada dibujo queda dentro de los topes.
    drawImage.mockClear()
    sizes = Array(12).fill(3_000_000)
    await encodeFrameAsJpeg(source, width, height)
    expect(drawImage.mock.calls.length).toBeGreaterThan(1)
    for (const call of drawImage.mock.calls as unknown as [unknown, number, number, number, number][]) {
      const [, , , w, h] = call
      expect(Math.max(w, h)).toBeLessThanOrEqual(FACE_SERVER_MAX_SIDE_PX)
      expect(w * h).toBeLessThanOrEqual(FACE_SERVER_MAX_PIXELS)
    }
  })

  it('el canvas vive en memoria (no se agrega al documento) y se libera al terminar', async () => {
    const before = document.querySelectorAll('canvas').length
    await encodeFrameAsJpeg(document.createElement('video'), 640, 480)
    expect(document.querySelectorAll('canvas').length).toBe(before)
    expect((contextSpy.mock.contexts[0] as HTMLCanvasElement).width).toBe(0)
  })

  it('si pesa 2 MB o más baja la calidad hasta que quepa', async () => {
    sizes = [3_000_000, 2_500_000, 1_500_000]
    const qualities: number[] = []
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(function (callback: BlobCallback, _type?: string, quality?: unknown) {
      qualities.push(quality as number)
      callback(new Blob([new Uint8Array(sizes.shift() ?? 1000)], { type: 'image/jpeg' }))
    })

    const blob = await encodeFrameAsJpeg(document.createElement('video'), 1280, 720)

    expect(blob?.size).toBe(1_500_000)
    expect(qualities).toEqual([0.9, 0.8, 0.7])
  })

  it('si ninguna calidad alcanza reduce el tamaño y vuelve a intentar', async () => {
    sizes = [3_000_000, 3_000_000, 3_000_000, 3_000_000]
    const blob = await encodeFrameAsJpeg(document.createElement('video'), 1280, 720)

    expect(blob?.size).toBeLessThan(2 * 1024 * 1024)
    expect(drawImage).toHaveBeenCalledTimes(2)
    expect(drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 960, 540)
  })

  it('sin contexto, sin blob o sin cuadro devuelve null', async () => {
    expect(await encodeFrameAsJpeg(document.createElement('video'), 0, 0)).toBeNull()
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null as never)
    expect(await encodeFrameAsJpeg(document.createElement('video'), 640, 480)).toBeNull()
  })
})

describe('classifyCameraFailure', () => {
  const named = (name: string) => Object.assign(new Error(name), { name })

  it('distingue permiso denegado, sin cámara y fallo al arrancar (igual que antes)', () => {
    expect(classifyCameraFailure(named('NotAllowedError'))).toBe('denied')
    expect(classifyCameraFailure(named('SecurityError'))).toBe('denied')
    expect(classifyCameraFailure(named('NotFoundError'))).toBe('unavailable')
    expect(classifyCameraFailure(named('OverconstrainedError'))).toBe('unavailable')
    expect(classifyCameraFailure(named('NotReadableError'))).toBe('error')
    expect(classifyCameraFailure('x')).toBe('error')
  })

  it('reconoce la cámara tomada por otra aplicación', () => {
    expect(isCameraBusyError(named('NotReadableError'))).toBe(true)
    expect(isCameraBusyError(named('TrackStartError'))).toBe(true)
    expect(isCameraBusyError(named('NotAllowedError'))).toBe(false)
  })
})
