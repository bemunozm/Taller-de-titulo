import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VisitQr } from '@/components/visits/VisitQr'
import { useVisitQrActions } from './useVisitQrActions'

const imageMock = vi.hoisted(() => ({
  svgToPngBlob: vi.fn<(svg: SVGSVGElement, size?: number, shortCode?: string) => Promise<Blob>>(),
}))
vi.mock('@/components/visits/visitQrImage', () => imageMock)

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

function Harness() {
  const { qrRef, isBusy, download, share } = useVisitQrActions({
    filename: 'visita-abc12345',
    shareText: 'Pase de visita para Ana',
    shortCode: null,
  })
  return (
    <>
      <VisitQr ref={qrRef} value="credencial-qr" size={52} />
      <button type="button" disabled={isBusy} onClick={() => void download()}>
        Guardar
      </button>
      <button type="button" disabled={isBusy} onClick={() => void share()}>
        Compartir
      </button>
    </>
  )
}

const PNG = new Blob(['png'], { type: 'image/png' })
const downloads: string[] = []

function defineNavigator(name: string, value: unknown) {
  Object.defineProperty(navigator, name, { value, configurable: true, writable: true })
}

function removeNavigator(name: string) {
  Reflect.deleteProperty(navigator, name)
}

class ClipboardItemStub {
  readonly items: Record<string, Blob>

  constructor(items: Record<string, Blob>) {
    this.items = items
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  downloads.length = 0
  imageMock.svgToPngBlob.mockResolvedValue(PNG)
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download)
  })
  vi.stubGlobal('ClipboardItem', ClipboardItemStub)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  removeNavigator('share')
  removeNavigator('canShare')
  removeNavigator('clipboard')
})

describe('VisitQr', () => {
  it('dibuja un QR accesible con el valor de la visita', () => {
    render(<VisitQr value="credencial-qr" size={120} />)

    const qr = screen.getByRole('img', { name: 'Código QR de la visita' })
    expect(qr.tagName.toLowerCase()).toBe('svg')
    expect(qr).toHaveAttribute('width', '120')
  })
})

describe('useVisitQrActions: guardar', () => {
  it('convierte el SVG del QR a PNG y lo descarga con el nombre indicado', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(downloads).toEqual(['visita-abc12345.png']))
    expect(imageMock.svgToPngBlob).toHaveBeenCalledTimes(1)
    expect(imageMock.svgToPngBlob.mock.calls[0]?.[0]).toBeInstanceOf(SVGElement)
    expect(toastMock.success).toHaveBeenCalledWith('Guardamos la imagen del código')
  })

  it('no suelta el object URL de inmediato: el enlace va al documento y se revoca con retraso', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:qr')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const attachedDuringClick: boolean[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      attachedDuringClick.push(this.isConnected)
      downloads.push(this.download)
    })
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(downloads).toEqual(['visita-abc12345.png']))

    expect(attachedDuringClick).toEqual([true])
    expect(document.querySelector('a[download]')).toBeNull()
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()

    const revoke = setTimeoutSpy.mock.calls.find(([, delay]) => typeof delay === 'number' && delay >= 1000)
    expect(revoke).toBeDefined()
    ;(revoke?.[0] as () => void)()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:qr')
  })

  it('si la conversión falla avisa con un toast y no descarga', async () => {
    imageMock.svgToPngBlob.mockRejectedValueOnce(new Error('canvas'))
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalled())
    expect(downloads).toEqual([])
  })
})

describe('useVisitQrActions: compartir', () => {
  it('con Web Share comparte el archivo PNG con título y texto', async () => {
    const user = userEvent.setup()
    const share = vi.fn().mockResolvedValue(undefined)
    defineNavigator('share', share)
    defineNavigator('canShare', () => true)
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    const payload = share.mock.calls[0]?.[0] as { title: string; text: string; files: File[] }
    expect(payload.title).toBe('Pase de visita')
    expect(payload.text).toBe('Pase de visita para Ana')
    expect(payload.files).toHaveLength(1)
    expect(payload.files[0]?.name).toBe('visita-abc12345.png')
    expect(payload.files[0]?.type).toBe('image/png')
    expect(downloads).toEqual([])
  })

  it('si la persona cierra la hoja de compartir no hay respaldo ni aviso', async () => {
    const user = userEvent.setup()
    const write = vi.fn()
    defineNavigator('share', vi.fn().mockRejectedValue(new DOMException('cancelado', 'AbortError')))
    defineNavigator('canShare', () => true)
    defineNavigator('clipboard', { write })
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Compartir' })).toBeEnabled())
    expect(write).not.toHaveBeenCalled()
    expect(downloads).toEqual([])
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(toastMock.info).not.toHaveBeenCalled()
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('sin Web Share copia la imagen al portapapeles', async () => {
    const user = userEvent.setup()
    const write = vi.fn().mockResolvedValue(undefined)
    defineNavigator('clipboard', { write })
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    const items = write.mock.calls[0]?.[0] as ClipboardItemStub[]
    expect(items[0]?.items['image/png']).toBe(PNG)
    expect(toastMock.success).toHaveBeenCalledWith('Copiamos la imagen del código. Pégala en tu chat.')
    expect(downloads).toEqual([])
  })

  it('si Web Share falla (no por cancelar) usa el portapapeles', async () => {
    const user = userEvent.setup()
    const write = vi.fn().mockResolvedValue(undefined)
    defineNavigator('share', vi.fn().mockRejectedValue(new Error('no soportado')))
    defineNavigator('canShare', () => true)
    defineNavigator('clipboard', { write })
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  })

  it('sin portapapeles descarga la imagen y lo avisa con un toast, no con alert()', async () => {
    const user = userEvent.setup()
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined)
    removeNavigator('clipboard')
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(downloads).toEqual(['visita-abc12345.png']))
    expect(toastMock.info).toHaveBeenCalledWith(
      'Tu dispositivo no puede compartir desde aquí. Guardamos la imagen del código.',
    )
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('si el portapapeles rechaza, descarga la imagen', async () => {
    const user = userEvent.setup()
    defineNavigator('clipboard', { write: vi.fn().mockRejectedValue(new Error('denegado')) })
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(downloads).toEqual(['visita-abc12345.png']))
  })
})

function HarnessWithCode({ shortCode }: { shortCode: string | null }) {
  const { qrRef, share, download } = useVisitQrActions({
    filename: 'visita-abc12345',
    shareText: 'Pase de visita para Ana. Muéstralo en la entrada.',
    shortCode,
  })
  return (
    <>
      <VisitQr ref={qrRef} value="credencial-qr" size={52} />
      <button type="button" onClick={() => void share()}>
        Compartir
      </button>
      <button type="button" onClick={() => void download()}>
        Guardar
      </button>
    </>
  )
}

describe('useVisitQrActions: código corto', () => {
  it('suma "Código: K7MQ-2RX9" al texto de compartir', async () => {
    const user = userEvent.setup()
    const share = vi.fn().mockResolvedValue(undefined)
    defineNavigator('share', share)
    defineNavigator('canShare', () => true)
    render(<HarnessWithCode shortCode="K7MQ2RX9" />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    const payload = share.mock.calls[0]?.[0] as { text: string }
    expect(payload.text).toBe('Pase de visita para Ana. Muéstralo en la entrada. Código: K7MQ-2RX9')
  })

  it('pide la imagen con el código agrupado para dibujarlo bajo el QR, al compartir y al guardar', async () => {
    const user = userEvent.setup()
    defineNavigator('share', vi.fn().mockResolvedValue(undefined))
    defineNavigator('canShare', () => true)
    render(<HarnessWithCode shortCode="k7mq2rx9" />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(imageMock.svgToPngBlob).toHaveBeenCalledTimes(2))
    for (const call of imageMock.svgToPngBlob.mock.calls) {
      expect(call[2]).toBe('K7MQ-2RX9')
    }
  })

  it('sin código corto el texto y la imagen quedan como hoy', async () => {
    const user = userEvent.setup()
    const share = vi.fn().mockResolvedValue(undefined)
    defineNavigator('share', share)
    defineNavigator('canShare', () => true)
    render(<HarnessWithCode shortCode={null} />)

    await user.click(screen.getByRole('button', { name: 'Compartir' }))

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    const payload = share.mock.calls[0]?.[0] as { text: string }
    expect(payload.text).toBe('Pase de visita para Ana. Muéstralo en la entrada.')
    expect(imageMock.svgToPngBlob.mock.calls[0]?.[2]).toBeUndefined()
  })
})
