import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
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
    expect(screen.getByRole('button', { name: 'Acceso' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Exterior' })).toHaveAttribute('aria-pressed', 'false')
    expect(FakePeerConnection.last.remoteAnswer).toBe('v=0 answer')
  })

  it('cambiar de cámara cierra el peer anterior antes de negociar la nueva', async () => {
    renderViewer()
    await flush()
    const first = FakePeerConnection.last

    fireEvent.click(screen.getByRole('button', { name: 'Exterior Sur' }))
    await flush()

    expect(first.closed).toBe(true)
    expect(FakePeerConnection.instances).toHaveLength(2)
    expect(FakePeerConnection.last.closed).toBe(false)
    expect(watchMock).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ cameraId: 'cam-sur' }))
    expect(screen.getByRole('button', { name: 'Exterior Sur' })).toHaveAttribute('aria-pressed', 'true')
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
    expect(screen.queryByRole('group', { name: 'Elegir cámara' })).not.toBeInTheDocument()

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
    fireEvent.click(screen.getByRole('button', { name: 'Exterior' }))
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
    expect(screen.queryByRole('group', { name: 'Elegir cámara' })).not.toBeInTheDocument()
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
