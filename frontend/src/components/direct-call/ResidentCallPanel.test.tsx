import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { act, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IDLE_RESIDENT_CALL, type ResidentCallState } from '@/services/residentDirectCall'
import { FakePeerConnection, installWebRtcStubs } from '@/test/webrtcStubs'
import { ResidentCallPanel } from './ResidentCallPanel'

const watchMock = vi.hoisted(() => vi.fn())
vi.mock('@/api/ConciergeAPI', () => ({ ConciergeAPI: { watchDirectCallCamera: watchMock } }))
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const CAMERAS = [
  { id: 'cam-acceso', name: 'Acceso' },
  { id: 'cam-exterior', name: 'Exterior' },
  { id: 'cam-sur', name: 'Exterior Sur' },
]

function call(overrides: Partial<ResidentCallState> = {}): ResidentCallState {
  return {
    ...IDLE_RESIDENT_CALL,
    phase: 'connected',
    sessionId: 'session-1',
    callId: '0f8b2c1e-1111-4111-8111-111111111111',
    connectedAt: Date.now(),
    maxDurationMs: 180_000,
    entranceCameras: CAMERAS,
    ...overrides,
  }
}

const reject = <button type="button">Rechazar</button>
const admit = <button type="button">Dejar entrar</button>

function renderPanel(state: ResidentCallState, props: Partial<ComponentProps<typeof ResidentCallPanel>> = {}) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <ResidentCallPanel call={state} tone="pass" reject={reject} admit={admit} {...props} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  installWebRtcStubs()
  watchMock.mockResolvedValue({ answer: 'v=0 answer', quality: 'sub' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ResidentCallPanel con cámaras de la entrada', () => {
  it('el video va arriba y Dejar entrar / Rechazar / Colgar quedan debajo', async () => {
    renderPanel(call())
    await act(() => vi.advanceTimersByTimeAsync(0))

    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    const cameras = within(panel).getByRole('region', { name: 'Cámaras de la entrada' })
    const hangUp = within(panel).getByRole('button', { name: 'Colgar' })
    const admit = within(panel).getByRole('button', { name: 'Dejar entrar' })
    const reject = within(panel).getByRole('button', { name: 'Rechazar' })
    const status = within(panel).getByText('En llamada con la visita')

    const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(before(cameras, status)).toBe(true)
    expect(before(status, reject)).toBe(true)
    expect(before(admit, hangUp)).toBe(true)
    expect(within(cameras).getAllByRole('radio', { checked: false }).map((radio) => radio.textContent)).toEqual(['Exterior', 'Exterior Sur'])
    expect(watchMock).toHaveBeenCalledWith('session-1', expect.objectContaining({ cameraId: 'cam-acceso' }))
  })

  it('con video, Colgar comparte fila con Rechazar y Dejar entrar (caben en 360x640)', async () => {
    renderPanel(call())
    await act(() => vi.advanceTimersByTimeAsync(0))

    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    const hangUp = within(panel).getByRole('button', { name: 'Colgar' })
    const admit = within(panel).getByRole('button', { name: 'Dejar entrar' })
    expect(hangUp.parentElement).toBe(admit.parentElement)
    expect(within(panel).getByText('Tu micrófono está activo')).toHaveClass('sr-only')
  })

  it('sin video, Colgar sigue siendo el botón ancho con texto', () => {
    renderPanel(call({ entranceCameras: [] }))
    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    const hangUp = within(panel).getByRole('button', { name: 'Colgar' })
    expect(hangUp).toHaveTextContent('Colgar')
    // Sin video no hay columnas: los controles quedan en el flujo normal de la tarjeta (envoltorio `contents`).
    expect(hangUp.parentElement).toHaveClass('contents')
    expect(hangUp.parentElement?.parentElement).toBe(panel)
  })

  it('mientras suena el marco de la entrada espera sin pedir video; al conectar se abre', async () => {
    const view = renderPanel(call({ phase: 'ringing', connectedAt: null }))
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(screen.getByRole('region', { name: 'Cámaras de la entrada' })).toBeInTheDocument()
    expect(screen.getByText('El video se abre al conectar la llamada.')).toBeInTheDocument()
    expect(watchMock).not.toHaveBeenCalled()

    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ResidentCallPanel call={call()} tone="pass" reject={null} admit={null} />
      </QueryClientProvider>,
    )
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(watchMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('El video se abre al conectar la llamada.')).not.toBeInTheDocument()
  })

  it('sin cámaras configuradas: solo audio, sin visor', () => {
    renderPanel(call({ entranceCameras: [] }))
    expect(screen.queryByRole('region', { name: 'Cámaras de la entrada' })).not.toBeInTheDocument()
    expect(watchMock).not.toHaveBeenCalled()
  })

  it('al terminar la llamada se cierra el video (peer cerrado, sin visor)', async () => {
    const view = renderPanel(call())
    await act(() => vi.advanceTimersByTimeAsync(0))
    const peer = FakePeerConnection.last

    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ResidentCallPanel call={call({ phase: 'ended', cause: 'resident_hangup' })} tone="pass" reject={null} admit={null} />
      </QueryClientProvider>,
    )

    expect(peer.closed).toBe(true)
    expect(screen.queryByRole('region', { name: 'Cámaras de la entrada' })).not.toBeInTheDocument()
  })

  it('mientras toma la llamada (aún sin callId) no negocia video', () => {
    renderPanel(call({ phase: 'starting', callId: null, connectedAt: null }))
    expect(screen.queryByRole('region', { name: 'Cámaras de la entrada' })).not.toBeInTheDocument()
  })
})

const VISITOR = { name: 'Marcelo Fuentes', unit: '14', plate: <span>KJ·TR·42</span> }

describe('ResidentCallPanel en el pop-up (consola de la llamada)', () => {
  const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('el video va primero, después el selector y al final la barra con la visita y las tres acciones', async () => {
    renderPanel(call(), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    await act(() => vi.advanceTimersByTimeAsync(0))

    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    const cameras = within(panel).getByRole('region', { name: 'Cámaras de la entrada' })
    const selector = within(cameras).getByRole('radiogroup', { name: 'Elegir cámara' })
    const footer = panel.querySelector('footer')
    expect(footer).not.toBeNull()
    const bar = within(footer as HTMLElement)

    expect(before(within(cameras).getByTestId('entrance-camera-video'), selector)).toBe(true)
    expect(before(cameras, footer as HTMLElement)).toBe(true)
    // La visita y el estado viven en la barra fija, igual que las acciones.
    expect(bar.getByText('Marcelo Fuentes')).toBeInTheDocument()
    expect(bar.getByText('Unidad 14')).toBeInTheDocument()
    expect(bar.getByText('KJ·TR·42')).toBeInTheDocument()
    expect(bar.getByText('En llamada con la visita')).toBeInTheDocument()
    expect(bar.getByText('0:00')).toBeInTheDocument()
    // La principal primero y Colgar al final: en pantalla y en el orden del teclado.
    const buttons = bar.getAllByRole('button').map((button) => button.textContent)
    expect(buttons).toEqual(['Dejar entrar', 'Rechazar', 'Colgar'])
  })

  it('Colgar lleva su texto visible y la barra no se desplaza con el video', async () => {
    renderPanel(call(), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    await act(() => vi.advanceTimersByTimeAsync(0))
    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    expect(within(panel).getByRole('button', { name: 'Colgar' })).not.toHaveClass('sr-only')
    // Solo la zona del video scrollea; la barra es hermana, fuera del scroll.
    const footer = panel.querySelector('footer') as HTMLElement
    const scroller = footer.previousElementSibling as HTMLElement
    expect(scroller.className).toContain('overflow-y-auto')
    expect(footer.classList).not.toContain('overflow-y-auto')
    expect(footer.classList).toContain('shrink-0')
  })

  it('suena: el video espera sin pedirse y el estado dice que conecta', async () => {
    renderPanel(call({ phase: 'ringing', connectedAt: null }), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(screen.getByText('El video se abre al conectar la llamada.')).toBeInTheDocument()
    expect(screen.getByText('Conectando…')).toBeInTheDocument()
    expect(screen.getByText('Uniendo el audio con la visita.')).toBeInTheDocument()
    expect(watchMock).not.toHaveBeenCalled()
  })

  it('sin cámaras configuradas: lo dice, no abre visor y las acciones siguen', () => {
    renderPanel(call({ entranceCameras: [] }), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    expect(within(panel).getByText('Este acceso no tiene cámaras configuradas: solo se escucha a la visita.')).toBeInTheDocument()
    expect(within(panel).queryByRole('region', { name: 'Cámaras de la entrada' })).not.toBeInTheDocument()
    expect(within(panel).getAllByRole('button').map((button) => button.textContent)).toEqual(['Dejar entrar', 'Rechazar', 'Colgar'])
    expect(watchMock).not.toHaveBeenCalled()
  })

  it('los avisos (llamada por QR, error) se quedan en la barra de acciones', () => {
    renderPanel(call({ entranceCameras: [] }), {
      tone: 'surface',
      layout: 'dialog',
      visitor: VISITOR,
      notice: <p role="alert">Algo falló</p>,
    })
    const footer = screen.getByRole('region', { name: 'Llamada con la visita' }).querySelector('footer') as HTMLElement
    expect(within(footer).getByRole('alert')).toHaveTextContent('Algo falló')
  })

  it('al terminar la llamada solo queda la línea que dice por qué (sin consola)', () => {
    renderPanel(call({ phase: 'ended', cause: 'resident_hangup' }), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    expect(screen.queryByRole('region', { name: 'Llamada con la visita' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/Colgaste/)
  })

  it('ocultar el video deja el marco en su sitio con "Video oculto" y un botón para volver', async () => {
    renderPanel(call(), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    await act(() => vi.advanceTimersByTimeAsync(0))
    const peer = FakePeerConnection.last
    screen.getByRole('button', { name: 'Ocultar video' }).click()
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(peer.closed).toBe(true)
    const cameras = screen.getByRole('region', { name: 'Cámaras de la entrada' })
    expect(within(cameras).getByTestId('entrance-camera-video')).toBeInTheDocument()
    expect(within(cameras).getByText('Video oculto')).toBeInTheDocument()
    expect(within(cameras).queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(within(cameras).getByRole('button', { name: 'Ver la entrada' })).toBeInTheDocument()
  })
})

describe('ResidentCallPanel: la línea de audio en pantallas bajas', () => {
  const subtitleOf = (text: string) => screen.getByText(text).closest('p') as HTMLElement

  it('"Aún no llega audio de la visita" se ve siempre (no se oculta en pantallas bajas)', () => {
    renderPanel(call({ entranceCameras: [] }), { tone: 'surface', layout: 'dialog', visitor: VISITOR })
    const line = subtitleOf('Aún no llega audio de la visita.')
    expect(line).not.toHaveClass('tight:hidden')
    expect(line).not.toHaveClass('sr-only')
  })

  it('con el audio bien, la línea sí se retira en pantallas bajas (el estado lo dice el indicador)', () => {
    renderPanel(call({ entranceCameras: [], activity: { remoteFlowing: true, remoteSpeaking: false, localSpeaking: false } }), {
      tone: 'surface',
      layout: 'dialog',
      visitor: VISITOR,
    })
    expect(subtitleOf('Se oye a la visita.')).toHaveClass('tight:hidden')
  })
})
