import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { ApiError } from '@/helpers/httpErrors'
import { FakePeerConnection, installWebRtcStubs } from '@/test/webrtcStubs'
import { EntranceCameraViewer } from './EntranceCameraViewer'

const watchMock = vi.hoisted(() => vi.fn())
vi.mock('@/api/ConciergeAPI', () => ({ ConciergeAPI: { watchDirectCallCamera: watchMock } }))
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const SESSION = 'session-1'
const CALL = '0f8b2c1e-1111-4111-8111-111111111111'
const CAMERAS = [
  { id: 'cam-acceso', name: 'Acceso' },
  { id: 'cam-exterior', name: 'Exterior' },
  { id: 'cam-sur', name: 'Exterior Sur' },
]

const flush = () => act(() => vi.advanceTimersByTimeAsync(0))

beforeEach(() => {
  vi.useFakeTimers()
  installWebRtcStubs()
  watchMock.mockResolvedValue({ answer: 'v=0 answer', quality: 'sub' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderViewer(cameras = CAMERAS, connected = true) {
  return render(<EntranceCameraViewer sessionId={SESSION} callId={CALL} cameras={cameras} tone="pass" connected={connected} />)
}

const peerNotReady = () => new ApiError('aún no', 409, null, null, false, 'peer_not_ready')

describe('EntranceCameraViewer', () => {
  it('arranca en la primera cámara, en sub-stream, por la ruta de la llamada', async () => {
    renderViewer()
    await flush()

    expect(watchMock).toHaveBeenCalledTimes(1)
    expect(watchMock).toHaveBeenCalledWith(
      SESSION,
      expect.objectContaining({ callId: CALL, cameraId: 'cam-acceso', offer: 'offer-sdp' }),
    )
    // The client never asks for a quality: the route always serves the sub-stream.
    expect(watchMock.mock.calls[0]?.[1]).not.toHaveProperty('quality')
    expect(screen.getByRole('radio', { name: 'Acceso' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Exterior' })).not.toBeChecked()
    expect(FakePeerConnection.last.remoteAnswer).toBe('v=0 answer')
  })

  it('cambiar de cámara cierra el peer anterior antes de negociar la nueva', async () => {
    renderViewer()
    await flush()
    const first = FakePeerConnection.last

    fireEvent.click(screen.getByRole('radio', { name: 'Exterior Sur' }))
    await flush()

    expect(first.closed).toBe(true)
    expect(FakePeerConnection.instances).toHaveLength(2)
    expect(FakePeerConnection.last.closed).toBe(false)
    expect(watchMock).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ cameraId: 'cam-sur' }))
    expect(screen.getByRole('radio', { name: 'Exterior Sur' })).toBeChecked()
    // Solo un peer abierto a la vez.
    expect(FakePeerConnection.instances.filter((pc) => !pc.closed)).toHaveLength(1)
  })

  it('ocultar el video cierra el peer; volver a mostrarlo abre uno nuevo', async () => {
    renderViewer()
    await flush()
    const first = FakePeerConnection.last

    fireEvent.click(screen.getByRole('button', { name: 'Ocultar video' }))
    await flush()
    expect(first.closed).toBe(true)
    expect(screen.queryByRole('radiogroup', { name: 'Elegir cámara' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Ver la entrada' }))
    await flush()
    expect(FakePeerConnection.instances).toHaveLength(2)
    expect(FakePeerConnection.last.closed).toBe(false)
  })

  it('al desmontarse (fin de la llamada) no queda ningún peer abierto', async () => {
    const { unmount } = renderViewer()
    await flush()
    unmount()
    expect(FakePeerConnection.instances.every((pc) => pc.closed)).toBe(true)
  })

  it('un 403 (llamada ajena o terminada) se muestra en el visor sin reintentar', async () => {
    watchMock.mockRejectedValue(new ApiError('no', 403))
    renderViewer()
    await flush()
    await act(() => vi.advanceTimersByTimeAsync(20_000))

    expect(watchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText('No tienes acceso a esta cámara')).toBeInTheDocument()
  })

  it('sin la llamada conectada no pide video: muestra una línea neutra, sin error', async () => {
    renderViewer(CAMERAS, false)
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(watchMock).not.toHaveBeenCalled()
    expect(FakePeerConnection.instances).toHaveLength(0)
    expect(screen.getByText('El video se abre al conectar la llamada.')).toBeInTheDocument()
  })

  it('409 peer_not_ready: reintenta en silencio cada 1,5 s y abre el video, sin mostrar error', async () => {
    watchMock.mockRejectedValueOnce(peerNotReady()).mockRejectedValueOnce(peerNotReady())
    renderViewer()
    await flush()
    expect(watchMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/No tienes acceso|no está disponible|No se pudo/i)).not.toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(1_500))
    expect(watchMock).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(1_500))
    expect(watchMock).toHaveBeenCalledTimes(3)
    expect(FakePeerConnection.last.remoteAnswer).toBe('v=0 answer')
  })

  it('los reintentos de peer_not_ready se cortan al cambiar de cámara (sin peticiones huérfanas)', async () => {
    watchMock.mockRejectedValue(peerNotReady())
    renderViewer()
    await flush()
    expect(watchMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('radio', { name: 'Exterior' }))
    await flush()
    const calls = watchMock.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(1_500))
    // Only the new camera keeps retrying.
    const later = watchMock.mock.calls.slice(calls).map((call) => (call[1] as { cameraId: string }).cameraId)
    expect(later.every((cameraId) => cameraId === 'cam-exterior')).toBe(true)
  })

  it('con una sola cámara no muestra selector, pero sí se puede ocultar', async () => {
    renderViewer([CAMERAS[0]!])
    await flush()
    expect(screen.queryByRole('radiogroup', { name: 'Elegir cámara' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ocultar video' })).toBeInTheDocument()
  })

  it('sin cámaras no muestra nada', () => {
    const { container } = renderViewer([])
    expect(container).toBeEmptyDOMElement()
    expect(watchMock).not.toHaveBeenCalled()
  })

  it('no ofrece capturar foto', async () => {
    renderViewer()
    await flush()
    act(() => FakePeerConnection.last.setConnectionState('connected'))
    expect(screen.queryByRole('button', { name: /capturar/i })).not.toBeInTheDocument()
  })
})

describe('EntranceCameraViewer: selector de cámara (grupo de radios)', () => {
  it('es un radiogroup: solo la cámara elegida entra en el orden de tabulación', async () => {
    renderViewer()
    await flush()
    const group = screen.getByRole('radiogroup', { name: 'Elegir cámara' })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(['0', '-1', '-1'])
  })

  it('las flechas mueven la elección y el foco, dan la vuelta; Inicio y Fin saltan a los extremos', async () => {
    renderViewer()
    await flush()
    const acceso = screen.getByRole('radio', { name: 'Acceso' })
    acceso.focus()

    fireEvent.keyDown(acceso, { key: 'ArrowRight' })
    await flush()
    const exterior = screen.getByRole('radio', { name: 'Exterior' })
    expect(exterior).toBeChecked()
    expect(exterior).toHaveFocus()
    expect(watchMock).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ cameraId: 'cam-exterior' }))

    fireEvent.keyDown(exterior, { key: 'End' })
    await flush()
    expect(screen.getByRole('radio', { name: 'Exterior Sur' })).toBeChecked()

    fireEvent.keyDown(screen.getByRole('radio', { name: 'Exterior Sur' }), { key: 'ArrowDown' })
    await flush()
    expect(screen.getByRole('radio', { name: 'Acceso' })).toBeChecked()

    fireEvent.keyDown(screen.getByRole('radio', { name: 'Acceso' }), { key: 'ArrowLeft' })
    await flush()
    expect(screen.getByRole('radio', { name: 'Exterior Sur' })).toBeChecked()

    fireEvent.keyDown(screen.getByRole('radio', { name: 'Exterior Sur' }), { key: 'Home' })
    await flush()
    expect(screen.getByRole('radio', { name: 'Acceso' })).toBeChecked()
    // Una sola sesión de cámara abierta a la vez.
    expect(FakePeerConnection.instances.filter((pc) => !pc.closed)).toHaveLength(1)
  })

  it('al cambiar de cámara el cuadro nuevo entra con el fundido corto (150 ms)', async () => {
    renderViewer()
    await flush()
    fireEvent.click(screen.getByRole('radio', { name: 'Exterior' }))
    await flush()
    const frame = screen.getByRole('group', { name: 'Cámara Exterior' })
    expect(frame.parentElement).toHaveClass('animate-camera-fade', 'motion-reduce:animate-none')
  })

  it('en la consola (stage) el video queda sobre el selector y ocultarlo mantiene el marco', async () => {
    render(<EntranceCameraViewer sessionId={SESSION} callId={CALL} cameras={CAMERAS} tone="surface" connected layout="stage" />)
    await flush()
    const video = screen.getByTestId('entrance-camera-video')
    const group = screen.getByRole('radiogroup', { name: 'Elegir cámara' })
    expect(Boolean(video.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Ocultar video' }))
    await flush()
    expect(screen.getByTestId('entrance-camera-video')).toBeInTheDocument()
    expect(screen.getByText('Video oculto')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  })
})

describe('EntranceCameraViewer: el video llena el alto en celular', () => {
  let size = { width: 390, height: 328 }
  const observers: Array<() => void> = []

  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          observers.push(callback)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const isFrame = this.getAttribute('data-testid') === 'entrance-camera-video'
      const { width, height } = isFrame ? size : { width: 0, height: 0 }
      return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }
    })
  })

  const fitOf = (container: HTMLElement) => container.querySelector('video')?.className ?? ''

  it('cover cuando el marco es más alto que 16:9 (el video crece con él) y contain cuando es más ancho', async () => {
    size = { width: 390, height: 328 }
    const { container } = render(<EntranceCameraViewer sessionId={SESSION} callId={CALL} cameras={CAMERAS} tone="surface" connected layout="stage" />)
    await flush()
    expect(fitOf(container)).toContain('object-cover')

    // El marco pasa a ser apaisado (p. ej. celular girado): ya no se recorta a la persona.
    size = { width: 541, height: 204 }
    act(() => observers.forEach((callback) => callback()))
    expect(fitOf(container)).toContain('object-contain')

    size = { width: 360, height: 250 }
    act(() => observers.forEach((callback) => callback()))
    expect(fitOf(container)).toContain('object-cover')
  })

  it('la tarjeta en línea nunca recorta (contain)', async () => {
    size = { width: 390, height: 328 }
    const { container } = render(<EntranceCameraViewer sessionId={SESSION} callId={CALL} cameras={CAMERAS} tone="surface" connected />)
    await flush()
    expect(fitOf(container)).toContain('object-contain')
  })
})
