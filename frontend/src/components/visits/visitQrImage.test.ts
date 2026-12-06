import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QR_EXPORT_SIZE, svgToPngBlob } from './visitQrImage'

interface FakeContext {
  fillStyle: string
  font: string
  textAlign: string
  textBaseline: string
  fillRect: ReturnType<typeof vi.fn>
  drawImage: ReturnType<typeof vi.fn>
  fillText: ReturnType<typeof vi.fn>
  measureText: ReturnType<typeof vi.fn>
}

let context: FakeContext
let canvasSize: { width: number; height: number }

function makeSvg(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', '120')
  svg.setAttribute('height', '120')
  return svg
}

beforeEach(() => {
  context = {
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 400 })),
  }
  canvasSize = { width: 0, height: 0 }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    canvasSize = { width: this.width, height: this.height }
    return context as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback) {
    callback(new Blob(['png'], { type: 'image/png' }))
  })
  // jsdom no carga imágenes: la fake las da por cargadas apenas se asigna el `src`.
  vi.stubGlobal(
    'Image',
    class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    },
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('svgToPngBlob', () => {
  it('sin código es cuadrada y no dibuja texto, como siempre', async () => {
    const blob = await svgToPngBlob(makeSvg())

    expect(blob.type).toBe('image/png')
    expect(canvasSize).toEqual({ width: QR_EXPORT_SIZE, height: QR_EXPORT_SIZE })
    expect(context.fillText).not.toHaveBeenCalled()
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, QR_EXPORT_SIZE, QR_EXPORT_SIZE)
  })

  it('con código suma una franja bajo el QR con la leyenda y el código agrupado, legible', async () => {
    await svgToPngBlob(makeSvg(), QR_EXPORT_SIZE, 'K7MQ-2RX9')

    expect(canvasSize.width).toBe(QR_EXPORT_SIZE)
    expect(canvasSize.height).toBeGreaterThan(QR_EXPORT_SIZE)
    // Fondo blanco en toda la imagen, franja incluida.
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, QR_EXPORT_SIZE, canvasSize.height)

    const texts = context.fillText.mock.calls.map((call) => call[0])
    expect(texts).toEqual(['O DICTA ESTE CÓDIGO', 'K7MQ-2RX9'])
    // El código se dibuja debajo del QR y centrado.
    for (const call of context.fillText.mock.calls) {
      expect(call[1]).toBe(QR_EXPORT_SIZE / 2)
      expect(call[2]).toBeGreaterThan(QR_EXPORT_SIZE)
    }
  })

  it('el código se dibuja grande: al menos un décimo del lado', async () => {
    let codeFont = ''
    context.fillText.mockImplementation((text: string) => {
      if (text === 'K7MQ-2RX9') codeFont = context.font
    })

    await svgToPngBlob(makeSvg(), QR_EXPORT_SIZE, 'K7MQ-2RX9')

    const size = Number(/(\d+)px/.exec(codeFont)?.[1])
    expect(size).toBeGreaterThanOrEqual(QR_EXPORT_SIZE / 10)
    expect(codeFont).toMatch(/mono/i)
  })

  it('si el código no cabe en el ancho achica la letra en vez de cortarlo', async () => {
    context.measureText.mockReturnValue({ width: QR_EXPORT_SIZE * 1.5 })
    let codeFont = ''
    context.fillText.mockImplementation((text: string) => {
      if (text === 'K7MQ-2RX9') codeFont = context.font
    })

    await svgToPngBlob(makeSvg(), QR_EXPORT_SIZE, 'K7MQ-2RX9')

    const size = Number(/(\d+)px/.exec(codeFont)?.[1])
    expect(size).toBeLessThan(QR_EXPORT_SIZE / 10)
  })

  it('falla con un mensaje claro si no hay canvas', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

    await expect(svgToPngBlob(makeSvg(), QR_EXPORT_SIZE, 'K7MQ-2RX9')).rejects.toThrow('No se pudo preparar la imagen del código QR')
  })
})
