import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

function renderPanel(state: ResidentCallState) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <ResidentCallPanel
        call={state}
        tone="pass"
        decisionActions={
          <>
            <button type="button">Rechazar</button>
            <button type="button">Dejar entrar</button>
          </>
        }
      />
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
    expect(within(cameras).getAllByRole('button', { pressed: false }).map((button) => button.textContent)).toEqual(['Exterior', 'Exterior Sur'])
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
    expect(hangUp.parentElement).toBe(panel)
  })

  it('mientras suena el marco de la entrada espera sin pedir video; al conectar se abre', async () => {
    const view = renderPanel(call({ phase: 'ringing', connectedAt: null }))
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(screen.getByRole('region', { name: 'Cámaras de la entrada' })).toBeInTheDocument()
    expect(screen.getByText('El video se abre al conectar la llamada.')).toBeInTheDocument()
    expect(watchMock).not.toHaveBeenCalled()

    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ResidentCallPanel call={call()} tone="pass" decisionActions={null} />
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
        <ResidentCallPanel call={call({ phase: 'ended', cause: 'resident_hangup' })} tone="pass" decisionActions={null} />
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
