import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { FLASH_DURATION_MS, NOTICE_DURATION_MS } from '@/helpers/cameraPlayerTiming'
import { GATE_PAUSE_DELAY_MS, GATE_RESUME_DELAY_MS } from '@/hooks/useViewportGate'
import {
  WHEP_DISCONNECT_GRACE_MS,
  WHEP_LOST_DELAY_MS,
  WHEP_MAX_RETRIES,
  WHEP_RETRY_BASE_DELAY_MS,
} from '@/hooks/useWhepStream'
import { FakeIntersectionObserver, FakePeerConnection, installWebRtcStubs } from '@/test/webrtcStubs'
import { CameraPlayer } from './CameraPlayer'

const postMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/axios', () => ({ default: { post: postMock } }))

const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

function forbiddenError(): AxiosError {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, { status: 403 } as AxiosResponse)
}

function renderPlayer(props: Partial<Parameters<typeof CameraPlayer>[0]> = {}) {
  return render(<CameraPlayer cameraId="mount-1" name="Acceso principal" location="Portón vehicular" {...props} />)
}

function getStatus(): string {
  return screen.getByRole('group').getAttribute('data-status') ?? ''
}

async function renderLivePlayer(props: Partial<Parameters<typeof CameraPlayer>[0]> = {}) {
  const view = renderPlayer(props)
  await flush()
  act(() => FakePeerConnection.last.setConnectionState('connected'))
  return view
}

beforeEach(() => {
  vi.useFakeTimers()
  installWebRtcStubs()
  // 0,5 => factor de jitter 1,0: el backoff de las pruebas sigue siendo exacto.
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  postMock.mockResolvedValue({ data: { answer: 'answer-sdp' } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  FakeIntersectionObserver.reset()
})

describe('CameraPlayer: calidad', () => {
  it('la prop quality llega al hook: "sub" viaja en el POST', async () => {
    renderPlayer({ quality: 'sub' })
    await flush()

    expect(postMock.mock.calls[0][1]).toEqual({ offer: 'offer-sdp', cameraMount: 'mount-1', quality: 'sub' })
  })

  it('sin la prop pide la principal, sin la clave quality, también en tile', async () => {
    renderPlayer({ variant: 'tile' })
    await flush()

    expect(Object.keys(postMock.mock.calls[0][1])).not.toContain('quality')
  })
})

describe('CameraPlayer: captura según la calidad servida', () => {
  it('en un cuadro en vivo con calidad servida "sub" no hay botón de captura', async () => {
    postMock.mockResolvedValue({ data: { answer: 'answer-sdp', quality: 'sub' } })
    await renderLivePlayer({ variant: 'tile', quality: 'sub', onExpand: () => undefined })

    expect(getStatus()).toBe('live')
    expect(screen.queryByRole('button', { name: 'Capturar foto' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ampliar cámara' })).toBeInTheDocument()
  })

  it('si pidió "sub" pero el backend sirvió "main", el botón se ve como siempre', async () => {
    postMock.mockResolvedValue({ data: { answer: 'answer-sdp', quality: 'main' } })
    await renderLivePlayer({ variant: 'tile', quality: 'sub', onExpand: () => undefined })

    expect(screen.getByRole('button', { name: 'Capturar foto' })).toBeInTheDocument()
  })

  it('un backend viejo (sin quality en la respuesta) deja el botón', async () => {
    await renderLivePlayer({ variant: 'tile', quality: 'sub', onExpand: () => undefined })

    expect(screen.getByRole('button', { name: 'Capturar foto' })).toBeInTheDocument()
  })

  it('la vista de una cámara (stage, principal) conserva el botón', async () => {
    await renderLivePlayer({ variant: 'stage', quality: 'main' })

    expect(screen.getByRole('button', { name: 'Capturar foto' })).toBeInTheDocument()
  })

  it('no aparece en ningún instante al renegociar de principal a sub', async () => {
    const { rerender } = await renderLivePlayer({ variant: 'tile', quality: 'main', onExpand: () => undefined })
    expect(screen.getByRole('button', { name: 'Capturar foto' })).toBeInTheDocument()

    postMock.mockResolvedValue({ data: { answer: 'answer-sdp', quality: 'sub' } })
    rerender(<CameraPlayer cameraId="mount-1" name="Acceso principal" variant="tile" quality="sub" onExpand={() => undefined} />)
    expect(screen.queryByRole('button', { name: 'Capturar foto' })).not.toBeInTheDocument()
    await flush()
    act(() => FakePeerConnection.last.setConnectionState('connected'))

    expect(getStatus()).toBe('live')
    expect(screen.queryByRole('button', { name: 'Capturar foto' })).not.toBeInTheDocument()
  })
})

describe('CameraPlayer: conexión', () => {
  it('muestra "Conectando…" con el nombre visible y pasa a en vivo al conectar', async () => {
    renderPlayer()
    await flush()

    expect(screen.getByText('Conectando…')).toBeInTheDocument()
    expect(screen.getByText('Acceso principal')).toBeInTheDocument()
    expect(postMock).toHaveBeenCalledWith(
      '/streams/whep',
      { offer: 'offer-sdp', cameraMount: 'mount-1' },
      expect.objectContaining({ signal: expect.anything() }),
    )
    expect(FakePeerConnection.last.remoteAnswer).toBe('answer-sdp')

    act(() => FakePeerConnection.last.setConnectionState('connected'))

    expect(screen.queryByText('Conectando…')).not.toBeInTheDocument()
    expect(getStatus()).toBe('live')
    expect(screen.getByText('EN VIVO')).toBeInTheDocument()
    expect(screen.queryByText('Conectado')).not.toBeInTheDocument()
  })

  it('el video no tiene controles nativos y es silencioso, sin picture-in-picture', async () => {
    const { container } = await renderLivePlayer()
    const video = container.querySelector('video')

    expect(video).not.toBeNull()
    expect(video).not.toHaveAttribute('controls')
    expect(video?.controls).toBe(false)
    expect(video?.muted).toBe(true)
    expect(video).toHaveAttribute('playsinline')
    expect(video).toHaveAttribute("disablepictureinpicture")
  })

  it('anuncia el estado en una región de estado accesible', async () => {
    renderPlayer()
    await flush()

    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('status')).toHaveTextContent('Conectando…')
  })

  it('reintenta con backoff y avisa "Reconectando, intento N de 3"', async () => {
    postMock.mockRejectedValue(new Error('socket hang up'))
    renderPlayer()
    await flush()

    expect(screen.getByText('Reconectando, intento 1 de 3')).toBeInTheDocument()
    expect(postMock).toHaveBeenCalledTimes(1)

    await flush(WHEP_RETRY_BASE_DELAY_MS - 1)
    expect(postMock).toHaveBeenCalledTimes(1)
    await flush(1)
    expect(postMock).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Reconectando, intento 2 de 3')).toBeInTheDocument()

    await flush(WHEP_RETRY_BASE_DELAY_MS * 2)
    expect(postMock).toHaveBeenCalledTimes(3)
    expect(screen.getByText('Reconectando, intento 3 de 3')).toBeInTheDocument()
  })

  it('tras agotar los reintentos muestra "sin conexión" sin el error crudo del servidor', async () => {
    postMock.mockRejectedValue(new Error('socket hang up'))
    renderPlayer()
    await flush(WHEP_RETRY_BASE_DELAY_MS * (2 ** WHEP_MAX_RETRIES - 1))

    expect(postMock).toHaveBeenCalledTimes(WHEP_MAX_RETRIES + 1)
    expect(getStatus()).toBe('failed')
    expect(screen.getByRole('status')).toHaveTextContent('Acceso principal sin conexión')
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
    expect(screen.queryByText(/socket hang up/)).not.toBeInTheDocument()
  })

  it('"Reintentar" reinicia la conexión desde cero', async () => {
    postMock.mockRejectedValue(new Error('boom'))
    renderPlayer()
    await flush(WHEP_RETRY_BASE_DELAY_MS * (2 ** WHEP_MAX_RETRIES - 1))
    expect(getStatus()).toBe('failed')
    const postsBefore = postMock.mock.calls.length

    postMock.mockResolvedValue({ data: { answer: 'answer-sdp' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await flush()

    expect(postMock.mock.calls.length).toBe(postsBefore + 1)
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    act(() => FakePeerConnection.last.setConnectionState('connected'))
    expect(getStatus()).toBe('live')
  })

  it('con un 403 explica la falta de acceso, sin botón y sin reintentar', async () => {
    postMock.mockRejectedValue(forbiddenError())
    renderPlayer()
    await flush()

    expect(screen.getByText('No tienes acceso a esta cámara')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()

    await flush(WHEP_RETRY_BASE_DELAY_MS * 8)
    expect(postMock).toHaveBeenCalledTimes(1)
  })

  it('si la conexión en vivo se cae, vuelve a conectar conservando el cuadro', async () => {
    await renderLivePlayer()
    const first = FakePeerConnection.last

    act(() => first.setConnectionState('failed'))
    await flush(WHEP_LOST_DELAY_MS)

    expect(first.closed).toBe(true)
    expect(screen.getByText('Reconectando, intento 1 de 3')).toBeInTheDocument()

    await flush(WHEP_RETRY_BASE_DELAY_MS)
    expect(FakePeerConnection.instances).toHaveLength(2)
    act(() => FakePeerConnection.last.setConnectionState('connected'))
    expect(getStatus()).toBe('live')
  })

  it('un "disconnected" que se recupera solo no provoca reconexión', async () => {
    await renderLivePlayer()
    const pc = FakePeerConnection.last

    act(() => pc.setConnectionState('disconnected'))
    await flush(WHEP_DISCONNECT_GRACE_MS - 100)
    act(() => pc.setConnectionState('connected'))
    await flush(WHEP_DISCONNECT_GRACE_MS)

    expect(pc.closed).toBe(false)
    expect(FakePeerConnection.instances).toHaveLength(1)
    expect(getStatus()).toBe('live')
  })

  it('al desmontar cierra la conexión y no deja reconexiones pendientes', async () => {
    postMock.mockRejectedValue(new Error('boom'))
    const { unmount } = renderPlayer()
    await flush()
    const pc = FakePeerConnection.last

    unmount()
    await flush(WHEP_RETRY_BASE_DELAY_MS * 10)

    expect(pc.closed).toBe(true)
    expect(FakePeerConnection.instances).toHaveLength(1)
    expect(postMock).toHaveBeenCalledTimes(1)
  })

  it('al cambiar de cámara cierra la conexión anterior y abre otra', async () => {
    const { rerender } = renderPlayer({ cameraId: 'mount-1' })
    await flush()
    const first = FakePeerConnection.last

    rerender(<CameraPlayer cameraId="mount-2" name="Otra" />)
    await flush()

    expect(first.closed).toBe(true)
    expect(FakePeerConnection.instances).toHaveLength(2)
    expect(postMock).toHaveBeenLastCalledWith(
      '/streams/whep',
      { offer: 'offer-sdp', cameraMount: 'mount-2' },
      expect.anything(),
    )
  })
})

describe('CameraPlayer: cámara desactivada', () => {
  it('no se conecta y dice "Cámara desactivada" sin botón', async () => {
    renderPlayer({ unavailableReason: 'inactive' })
    await flush()

    expect(screen.getByText('Cámara desactivada')).toBeInTheDocument()
    expect(screen.getByText('Acceso principal')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(FakePeerConnection.instances).toHaveLength(0)
    expect(postMock).not.toHaveBeenCalled()
  })

  it('una cámara no registrada se explica igual, sin jerga técnica', async () => {
    renderPlayer({ unavailableReason: 'unregistered' })
    await flush()

    expect(screen.getByText('Cámara desactivada')).toBeInTheDocument()
    expect(screen.queryByText(/gateway|medios/i)).not.toBeInTheDocument()
  })
})

describe('CameraPlayer: pausa automática', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  })

  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  it('no se conecta hasta estar en pantalla', async () => {
    renderPlayer()
    await flush(5000)

    expect(FakePeerConnection.instances).toHaveLength(0)
    expect(screen.queryByText('En pausa')).not.toBeInTheDocument()

    act(() => FakeIntersectionObserver.emitToAll(true))
    await flush()
    expect(FakePeerConnection.instances).toHaveLength(1)
  })

  it('al salir de pantalla suelta la conexión y al volver reconecta', async () => {
    renderPlayer()
    act(() => FakeIntersectionObserver.emitToAll(true))
    await flush()
    const first = FakePeerConnection.last
    act(() => first.setConnectionState('connected'))

    act(() => FakeIntersectionObserver.emitToAll(false))
    await flush(GATE_PAUSE_DELAY_MS - 1)
    expect(first.closed).toBe(false)

    await flush(1)
    expect(first.closed).toBe(true)
    expect(getStatus()).toBe('paused')
    expect(screen.getByText(/En pausa/)).toBeInTheDocument()

    act(() => FakeIntersectionObserver.emitToAll(true))
    await flush(GATE_RESUME_DELAY_MS - 1)
    expect(FakePeerConnection.instances).toHaveLength(1)
    await flush(1)

    expect(FakePeerConnection.instances).toHaveLength(2)
    expect(postMock).toHaveBeenCalledTimes(2)
  })

  it('un scroll rápido (sale y vuelve a entrar) no desconecta', async () => {
    renderPlayer()
    act(() => FakeIntersectionObserver.emitToAll(true))
    await flush()
    const pc = FakePeerConnection.last
    act(() => pc.setConnectionState('connected'))

    act(() => FakeIntersectionObserver.emitToAll(false))
    await flush(GATE_PAUSE_DELAY_MS / 2)
    act(() => FakeIntersectionObserver.emitToAll(true))
    await flush(GATE_PAUSE_DELAY_MS * 2)

    expect(pc.closed).toBe(false)
    expect(getStatus()).toBe('live')
  })

  it('se pausa cuando la pestaña se oculta', async () => {
    renderPlayer()
    act(() => FakeIntersectionObserver.emitToAll(true))
    await flush()
    const pc = FakePeerConnection.last
    act(() => pc.setConnectionState('connected'))

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flush(GATE_PAUSE_DELAY_MS)
    expect(pc.closed).toBe(true)

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flush(GATE_RESUME_DELAY_MS)
    expect(FakePeerConnection.instances).toHaveLength(2)
  })

  it('desconecta el observador al desmontar', async () => {
    const { unmount } = renderPlayer()
    unmount()

    expect(FakeIntersectionObserver.instances.every((observer) => observer.disconnected)).toBe(true)
  })

  it('el modo mínimo no se pausa: se conecta aunque no se vea', async () => {
    renderPlayer({ minimal: true })
    await flush()

    expect(FakePeerConnection.instances).toHaveLength(1)
  })
})

describe('CameraPlayer: captura de foto', () => {
  it('sin cuadro disponible avisa que la cámara aún no muestra imagen', async () => {
    await renderLivePlayer()

    fireEvent.click(screen.getByRole('button', { name: 'Capturar foto' }))
    await flush()

    expect(screen.getByText('La cámara aún no muestra imagen')).toBeInTheDocument()

    await flush(NOTICE_DURATION_MS)
    expect(screen.queryByText('La cámara aún no muestra imagen')).not.toBeInTheDocument()
  })

  it('descarga un PNG con nombre de cámara, fecha y hora, y avisa dentro del cuadro', async () => {
    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: () => undefined,
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(new Blob(['png'], { type: 'image/png' }))
    })

    const { container } = await renderLivePlayer({ name: 'Acceso Principal Ñandú' })
    const video = container.querySelector('video')
    if (!video) throw new Error('video element not found')
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 })
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 360 })

    fireEvent.click(screen.getByRole('button', { name: 'Capturar foto' }))
    await flush()

    expect(downloads).toHaveLength(1)
    expect(downloads[0]).toMatch(/^acceso-principal-nandu-\d{4}-\d{2}-\d{2}-\d{6}\.png$/)
    expect(screen.getByText('Foto guardada')).toBeInTheDocument()

    await flush(FLASH_DURATION_MS)
    await flush(NOTICE_DURATION_MS)
    expect(screen.queryByText('Foto guardada')).not.toBeInTheDocument()
  })

  it('el modo mínimo no ofrece ningún control ni muestra el nombre', async () => {
    await renderLivePlayer({ minimal: true })

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText('Acceso principal')).not.toBeInTheDocument()
    expect(screen.queryByText('EN VIVO')).not.toBeInTheDocument()
  })
})

describe('CameraPlayer: controles y pantalla completa', () => {
  afterEach(() => {
    delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen
    delete (document as { fullscreenElement?: unknown }).fullscreenElement
  })

  it('en un mosaico, tocar el cuadro lo amplía y los botones no propagan el clic', async () => {
    const onExpand = vi.fn()
    await renderLivePlayer({ variant: 'tile', onExpand })

    fireEvent.click(screen.getByRole('group'))
    expect(onExpand).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Capturar foto' }))
    expect(onExpand).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Ampliar cámara' }))
    expect(onExpand).toHaveBeenCalledTimes(2)
  })

  it('pide pantalla completa sobre el contenedor y muestra los controles de salida arriba', async () => {
    const requestFullscreen = vi.fn(() => Promise.resolve())
    ;(HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen = requestFullscreen
    await renderLivePlayer()
    const group = screen.getByRole('group')

    fireEvent.click(screen.getByRole('button', { name: 'Pantalla completa' }))
    expect(requestFullscreen).toHaveBeenCalledTimes(1)
    expect(requestFullscreen.mock.contexts[0]).toBe(group)

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: group })
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'))
    })

    expect(screen.getByRole('button', { name: 'Salir de pantalla completa' })).toBeInTheDocument()
  })

  it('en iPhone cae al modo de pantalla completa nativo del video', async () => {
    const enter = vi.fn()
    ;(HTMLVideoElement.prototype as { webkitEnterFullscreen?: unknown }).webkitEnterFullscreen = enter
    try {
      await renderLivePlayer()
      fireEvent.click(screen.getByRole('button', { name: 'Pantalla completa' }))
      expect(enter).toHaveBeenCalledTimes(1)
    } finally {
      delete (HTMLVideoElement.prototype as { webkitEnterFullscreen?: unknown }).webkitEnterFullscreen
    }
  })

  it('el botón de pantalla completa no aparece donde no hay ninguna API', async () => {
    await renderLivePlayer()

    expect(screen.queryByRole('button', { name: 'Pantalla completa' })).not.toBeInTheDocument()
  })
})
