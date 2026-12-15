import { act, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCameraCapture } from '@/hooks/useCameraCapture'
import { renderWithProviders } from '@/test/renderWithProviders'
import { CameraCapture } from './CameraCapture'

vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

function fakeStream() {
  const track = { stop: vi.fn() }
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream }
}

function stubMediaDevices(getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | undefined) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: getUserMedia ? { getUserMedia } : undefined })
}

function domError(name: string) {
  return Object.assign(new Error(name), { name })
}

function Harness({ onCapture = vi.fn() }: { onCapture?: (file: File) => void }) {
  const camera = useCameraCapture({ onCapture })
  return (
    <>
      <button type="button" onClick={camera.open}>
        Abrir cámara
      </button>
      <CameraCapture camera={camera} title="Capturar Foto" />
    </>
  )
}

beforeEach(() => {
  // jsdom no implementa play() de un video.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  stubMediaDevices(undefined)
})

describe('CameraCapture', () => {
  it('permiso denegado: explica qué hacer y ofrece reintentar, sin dejar nada encendido', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(domError('NotAllowedError'))
    stubMediaDevices(getUserMedia)
    renderWithProviders(<Harness />)

    await userEvent.click(screen.getByRole('button', { name: 'Abrir cámara' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No tenemos permiso para usar la cámara')
    expect(alert).toHaveTextContent('configuración de tu navegador')
    expect(screen.queryByRole('button', { name: 'Capturar' })).not.toBeInTheDocument()

    // Reintentar vuelve a pedir el permiso.
    const { stream } = fakeStream()
    getUserMedia.mockResolvedValueOnce(stream)
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('button', { name: 'Capturar' })).toBeEnabled()
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })

  it('equipo sin cámara: lo dice y sugiere elegir una foto de la galería', async () => {
    stubMediaDevices(vi.fn().mockRejectedValue(domError('NotFoundError')))
    renderWithProviders(<Harness />)

    await userEvent.click(screen.getByRole('button', { name: 'Abrir cámara' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No encontramos una cámara')
    expect(screen.getByRole('alert')).toHaveTextContent('galería')
  })

  it('navegador sin mediaDevices (página no segura): también se muestra como equipo sin cámara', async () => {
    stubMediaDevices(undefined)
    renderWithProviders(<Harness />)

    await userEvent.click(screen.getByRole('button', { name: 'Abrir cámara' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No encontramos una cámara')
  })

  it('otro fallo (cámara en uso): mensaje distinto, con reintento', async () => {
    stubMediaDevices(vi.fn().mockRejectedValue(domError('NotReadableError')))
    renderWithProviders(<Harness />)

    await userEvent.click(screen.getByRole('button', { name: 'Abrir cámara' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos encender la cámara')
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('cancelar apaga la cámara (la luz del equipo) y cierra el diálogo', async () => {
    const { stream, track } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    renderWithProviders(<Harness />)

    await userEvent.click(screen.getByRole('button', { name: 'Abrir cámara' }))
    await screen.findByRole('button', { name: 'Capturar' })
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(track.stop).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Capturar' })).not.toBeInTheDocument())
  })

  it('capturar entrega un JPEG, apaga la cámara y cierra', async () => {
    const { stream, track } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(640)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(480)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob(['x'], { type: 'image/jpeg' })))
    const onCapture = vi.fn()
    renderWithProviders(<Harness onCapture={onCapture} />)

    await userEvent.click(screen.getByRole('button', { name: 'Abrir cámara' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Capturar' }))

    await waitFor(() => expect(onCapture).toHaveBeenCalledTimes(1))
    const file = onCapture.mock.calls[0]?.[0] as File
    expect(file).toBeInstanceOf(File)
    expect(file.type).toBe('image/jpeg')
    expect(track.stop).toHaveBeenCalledTimes(1)
  })
})

describe('useCameraCapture', () => {
  it('al desmontar apaga la cámara encendida', async () => {
    const { stream, track } = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValue(stream))
    const { result, unmount } = renderHook(() => useCameraCapture({ onCapture: vi.fn() }))

    act(() => result.current.open())
    await waitFor(() => expect(result.current.status).toBe('live'))
    unmount()

    expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('si el permiso llega después de cerrar, apaga esa cámara y no reabre el diálogo', async () => {
    const { stream, track } = fakeStream()
    let grant: (stream: MediaStream) => void = () => undefined
    stubMediaDevices(vi.fn().mockReturnValue(new Promise<MediaStream>((resolve) => (grant = resolve))))
    const { result } = renderHook(() => useCameraCapture({ onCapture: vi.fn() }))

    act(() => result.current.open())
    expect(result.current.status).toBe('starting')
    act(() => result.current.close())
    await act(async () => grant(stream))

    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(result.current.status).toBe('closed')
  })

  it('abrir dos veces seguidas deja una sola cámara encendida', async () => {
    const first = fakeStream()
    const second = fakeStream()
    stubMediaDevices(vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream))
    const { result } = renderHook(() => useCameraCapture({ onCapture: vi.fn() }))

    act(() => {
      result.current.open()
      result.current.open()
    })
    await waitFor(() => expect(result.current.status).toBe('live'))

    expect(first.track.stop).toHaveBeenCalledTimes(1)
    expect(second.track.stop).not.toHaveBeenCalled()
  })
})
