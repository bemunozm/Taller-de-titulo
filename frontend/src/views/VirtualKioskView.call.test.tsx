import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getKioskPrivacyNoticeParts } from '@/helpers/kioskPrivacyNotice'
import type { LiveVoiceOptions } from '@/services/liveVoiceTransport'
import type { VisitorCallStartResponse } from '@/api/VisitorCallAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { VirtualKioskView } from './VirtualKioskView'

const apiMock = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), request: vi.fn() }))
// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const voiceMock = vi.hoisted(() => ({
  requestKioskMicrophone: vi.fn(),
  connectLiveVoice: vi.fn(),
  close: vi.fn(),
}))
vi.mock('@/services/liveVoiceTransport', () => ({
  requestKioskMicrophone: voiceMock.requestKioskMicrophone,
  connectLiveVoice: voiceMock.connectLiveVoice,
}))

/** Socket `/visitor` simulado: los tests emiten como si fuera el servidor. */
const socketHub = vi.hoisted(() => {
  const handlers = new Map<string, Set<(payload: unknown) => void>>()
  return {
    handlers,
    emit(event: string, payload: unknown) {
      handlers.get(event)?.forEach((handler) => handler(payload))
    },
  }
})
vi.mock('@/services/visitorSocket', () => ({
  VisitorSocketClient: class {
    connect(): void {}
    refreshAuth(): void {}
    reconnectNow(): void {}
    disconnect(): void {}
    isConnected(): boolean {
      return true
    }
    async whenConnected(): Promise<boolean> {
      return true
    }
    on(event: string, handler: (payload: unknown) => void): () => void {
      const set = socketHub.handlers.get(event) ?? new Set()
      set.add(handler)
      socketHub.handlers.set(event, set)
      return () => set.delete(handler)
    }
  },
}))

const ACCESS_TOKEN = 'tok_AbC-123'
const SESSION_ID = 'call-1'

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

let startResult: () => Promise<unknown>

function mockApi() {
  apiMock.post.mockImplementation(async (url: string) => {
    if (url === '/concierge/visitor/sessions') {
      return { data: { visitorToken: 'vt-1', expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(), condominium: { name: 'Condominio San Lorenzo' } } }
    }
    if (url === '/concierge/voice/sessions') return startResult()
    if (url.endsWith('/end')) return { data: undefined }
    if (url.endsWith('/status')) return { data: { active: true, residentResponse: 'pending', visitId: null, entryRegistered: null } }
    throw new Error(`URL inesperada: ${url}`)
  })
}

function voiceCalls(url: string) {
  return apiMock.post.mock.calls.filter(([called]) => called === url)
}

function HistoryProbe() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(-1)}>
      probe-atras
    </button>
  )
}

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route
        path="/acceso/:accessToken"
        element={
          <>
            <VirtualKioskView />
            <HistoryProbe />
          </>
        }
      />
    </Routes>,
    { route: `/acceso/${ACCESS_TOKEN}` },
  )
}

const microphoneTrack = { stop: vi.fn(), addEventListener: vi.fn() }

async function openNotice(user: ReturnType<typeof userEvent.setup>, house = 'a-303') {
  await user.click(await screen.findByRole('button', { name: /llamar a una casa/i }))
  const input = await screen.findByLabelText('Número de casa o departamento')
  await user.type(input, house)
  await user.click(screen.getByRole('button', { name: 'Llamar' }))
  return screen.findByRole('heading', { name: 'Antes de hablar con Sofía' })
}

async function startCall(user: ReturnType<typeof userEvent.setup>) {
  await openNotice(user)
  await user.click(screen.getByRole('button', { name: 'Continuar' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  socketHub.handlers.clear()
  startResult = async () => ({ data: { sessionId: SESSION_ID, sdpAnswer: 'v=0 answer', maxCallSeconds: 360 } })
  mockApi()
  voiceMock.requestKioskMicrophone.mockResolvedValue({ getTracks: () => [microphoneTrack] })
  voiceMock.connectLiveVoice.mockImplementation(async (options: LiveVoiceOptions<VisitorCallStartResponse>) => {
    const session = await options.negotiate('v=0 offer')
    return { session, close: voiceMock.close }
  })
  vi.stubGlobal('RTCPeerConnection', class {})
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn() } })
  // jsdom no implementa la reproducción de medios.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('VirtualKioskView: llamar a una casa', () => {
  it('pide la casa en un campo de texto que acepta letras y guion, sin lista de casas', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: /llamar a una casa/i }))
    const input = await screen.findByLabelText('Número de casa o departamento')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('autocapitalize', 'characters')
    expect(input).toHaveAttribute('maxlength', '32')
    expect(input).not.toHaveAttribute('list')
    expect(screen.getByRole('button', { name: 'Llamar' })).toBeDisabled()
    await user.type(input, 'a-303')
    expect(screen.getByRole('button', { name: 'Llamar' })).toBeEnabled()
  })

  it('aviso previo: el MISMO texto del kiosko fijo y enlace a la política; el micrófono no se pide antes de "Continuar"', async () => {
    const user = userEvent.setup()
    renderPage()
    const heading = await openNotice(user)
    expect(heading).toHaveFocus()
    for (const part of getKioskPrivacyNoticeParts()) {
      expect(screen.getByText(part)).toBeInTheDocument()
    }
    expect(screen.getByRole('link', { name: /aviso de privacidad completo/i })).toHaveAttribute('href', '/privacy-policy')
    expect(voiceMock.requestKioskMicrophone).not.toHaveBeenCalled()
    expect(voiceCalls('/concierge/voice/sessions')).toHaveLength(0)
  })

  it('"Cancelar" en el aviso vuelve a la casa sin pedir el micrófono ni crear la llamada', async () => {
    const user = userEvent.setup()
    renderPage()
    await openNotice(user)
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(await screen.findByLabelText('Número de casa o departamento')).toHaveValue('a-303')
    expect(voiceMock.requestKioskMicrophone).not.toHaveBeenCalled()
    expect(voiceCalls('/concierge/voice/sessions')).toHaveLength(0)
  })

  it('flujo feliz: llamada, datos registrados, espera del residente y aprobación con apertura', async () => {
    const user = userEvent.setup()
    renderPage()
    await startCall(user)

    expect(await screen.findByRole('heading', { name: /llamada a la casa a-303/i })).toBeInTheDocument()
    expect(voiceMock.requestKioskMicrophone).toHaveBeenCalledTimes(1)
    expect(apiMock.post).toHaveBeenCalledWith(
      '/concierge/voice/sessions',
      { houseNumber: 'a-303', sdpOffer: 'v=0 offer' },
      expect.objectContaining({ headers: { 'X-Visitor-Token': 'vt-1' }, withCredentials: false }),
    )
    // El audio remoto va a un <audio playsInline> de la página.
    const audio = voiceMock.connectLiveVoice.mock.calls[0][0].audio as HTMLAudioElement
    expect(audio).toBeInstanceOf(HTMLAudioElement)
    expect(audio.hasAttribute('playsinline')).toBe(true)

    act(() => {
      socketHub.emit('concierge:voice_event', {
        type: 'tool_result',
        sessionId: SESSION_ID,
        tool: 'guardar_datos_visitante',
        result: { success: true, data: { saved: { nombre: 'Ana Pérez', rut: '12.345.678-5', patente: 'BBCD12', motivo: null, casa: 'A-303' } } },
      })
      socketHub.emit('concierge:voice_event', { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
    })
    const data = screen.getByRole('region', { name: 'Datos que registró Sofía' })
    expect(data).toHaveTextContent('Ana Pérez')
    expect(data).toHaveTextContent('12.345.678-5')
    expect(data).toHaveTextContent('BBCD12')
    expect(data).not.toHaveTextContent('Motivo')
    expect(screen.getByRole('status')).toHaveTextContent('Esperando la respuesta del residente.')

    act(() => {
      socketHub.emit(`visitor:response:${SESSION_ID}`, { sessionId: SESSION_ID, approved: true, entryRegistered: true, timestamp: new Date().toISOString() })
      socketHub.emit('concierge:voice_event', { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    })
    expect(await screen.findByText('El residente autorizó tu ingreso. La puerta se está abriendo.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    expect(await screen.findByRole('button', { name: /llamar a una casa/i })).toBeInTheDocument()
  })

  it('aviso de cierre: aparece con closing, se retira con closing_cancelled y desaparece al terminar', async () => {
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    expect(await screen.findByRole('heading', { name: /llamada a la casa a-303/i })).toBeInTheDocument()
    const CLOSING_TEXT = 'La llamada terminará en unos segundos'
    expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument()

    act(() => {
      socketHub.emit('concierge:voice_event', { type: 'closing', sessionId: SESSION_ID, reason: 'farewell', deadlineMs: 8000, expectFarewell: true })
    })
    expect(screen.getByText(CLOSING_TEXT)).toBeInTheDocument()
    // Colgar sigue a mano.
    expect(screen.getByRole('button', { name: 'Colgar' })).toBeEnabled()

    act(() => {
      socketHub.emit('concierge:voice_event', { type: 'closing_cancelled', sessionId: SESSION_ID })
    })
    expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument()

    act(() => {
      socketHub.emit('concierge:voice_event', { type: 'closing', sessionId: SESSION_ID, reason: 'silence', deadlineMs: 8000, expectFarewell: true })
    })
    expect(screen.getByText(CLOSING_TEXT)).toBeInTheDocument()
    act(() => {
      socketHub.emit('concierge:voice_event', { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    })
    await waitFor(() => expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument())
  })

  it('aprobada en vehículo: dice que el portón se está abriendo', async () => {
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    await screen.findByRole('heading', { name: /llamada a la casa/i })
    act(() => {
      socketHub.emit(`visitor:response:${SESSION_ID}`, { sessionId: SESSION_ID, approved: true, entryRegistered: true, access: 'vehicular' })
      socketHub.emit('concierge:voice_event', { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    })
    expect(await screen.findByText('El residente autorizó tu ingreso. El portón se está abriendo.')).toBeInTheDocument()
  })

  it('aprobada sin apertura: manda a portería', async () => {
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    await screen.findByRole('heading', { name: /llamada a la casa/i })
    act(() => {
      socketHub.emit(`visitor:response:${SESSION_ID}`, { sessionId: SESSION_ID, approved: true, entryRegistered: false })
      socketHub.emit('concierge:voice_event', { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    })
    expect(await screen.findByText('El residente autorizó tu ingreso, pero la puerta no se abrió sola. Espera en portería.')).toBeInTheDocument()
  })

  it('"Colgar" pide confirmación; "Sí, colgar" termina la llamada como completada', async () => {
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    await user.click(await screen.findByRole('button', { name: 'Colgar' }))
    const dialog = screen.getByRole('alertdialog', { name: '¿Terminar la llamada?' })
    expect(within(dialog).getByRole('button', { name: 'Seguir en la llamada' })).toHaveFocus()
    expect(voiceCalls(`/concierge/voice/sessions/${SESSION_ID}/end`)).toHaveLength(0)

    await user.click(within(dialog).getByRole('button', { name: 'Sí, colgar' }))
    await waitFor(() => expect(voiceCalls(`/concierge/voice/sessions/${SESSION_ID}/end`)).toHaveLength(1))
    expect(voiceCalls(`/concierge/voice/sessions/${SESSION_ID}/end`)[0][1]).toEqual({ reason: 'completed' })
    expect(voiceMock.close).toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'Terminaste la llamada' })).toBeInTheDocument()
  })

  it('"atrás" durante la llamada no la abandona: pide confirmar que cuelga', async () => {
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    await screen.findByRole('button', { name: 'Colgar' })
    await user.click(screen.getByRole('button', { name: 'probe-atras' }))
    expect(await screen.findByRole('alertdialog', { name: '¿Terminar la llamada?' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /llamada a la casa/i })).toBeInTheDocument()
    expect(voiceCalls(`/concierge/voice/sessions/${SESSION_ID}/end`)).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Seguir en la llamada' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Colgar' })).toHaveFocus()
  })

  it('pagehide termina la llamada con fetch keepalive y el header del visitante', async () => {
    vi.stubEnv('VITE_API_URL', 'https://api.test/api/v1')
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    await screen.findByRole('button', { name: 'Colgar' })

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.test/api/v1/concierge/voice/sessions/${SESSION_ID}/end`,
      expect.objectContaining({ method: 'POST', keepalive: true, headers: expect.objectContaining({ 'X-Visitor-Token': 'vt-1' }) }),
    )
  })

  it('línea ocupada: lo dice y ofrece reintentar', async () => {
    startResult = async () => {
      throw httpError(409, { statusCode: 409, message: 'x', code: 'line_busy' })
    }
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    expect(await screen.findByText('La línea está ocupada. Intenta de nuevo en un momento.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
    expect(microphoneTrack.stop).toHaveBeenCalled()
  })

  it('casa no disponible: vuelve al campo con el aviso, para corregir el número', async () => {
    startResult = async () => {
      throw httpError(409, { statusCode: 409, message: 'x', code: 'house_unavailable' })
    }
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No fue posible llamar a esa casa en este momento. Revisa el número o pide ayuda en portería.',
    )
    expect(screen.getByLabelText('Número de casa o departamento')).toHaveAttribute('aria-invalid', 'true')
  })

  it.each([
    [429, { statusCode: 429, message: 'x', code: 'daily_limit_reached' }, /máximo de llamadas de hoy/],
    [429, { statusCode: 429, message: 'Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.' }, /Intenta más tarde o pide ayuda en portería/],
    [409, { statusCode: 409, message: 'x', code: 'call_already_active' }, /Ya tienes una llamada en curso/],
  ])('HTTP %i %o: muestra el texto propio', async (status, body, text) => {
    startResult = async () => {
      throw httpError(status, body)
    }
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })

  it('micrófono denegado: explica cómo permitirlo y deja reintentar, sin crear la llamada', async () => {
    voiceMock.requestKioskMicrophone.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    const user = userEvent.setup()
    renderPage()
    await startCall(user)
    expect(await screen.findByRole('heading', { name: 'Necesitamos tu micrófono' })).toBeInTheDocument()
    expect(voiceCalls('/concierge/voice/sessions')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('heading', { name: /llamada a la casa/i })).toBeInTheDocument()
    expect(voiceMock.requestKioskMicrophone).toHaveBeenCalledTimes(2)
  })

  it('navegador sin WebRTC (lector de QR embebido): sugiere Safari o Chrome y permite copiar el enlace', async () => {
    vi.stubGlobal('RTCPeerConnection', undefined)
    const user = userEvent.setup()
    // Después de setup(): user-event instala su propio portapapeles.
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    renderPage()
    await user.click(await screen.findByRole('button', { name: /llamar a una casa/i }))
    expect(await screen.findByRole('heading', { name: 'Este navegador no permite llamadas' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copiar enlace' }))
    expect(writeText).toHaveBeenCalledWith(window.location.href)
    expect(await screen.findByText('Enlace copiado. Pégalo en Safari o Chrome.')).toBeInTheDocument()
    Reflect.deleteProperty(navigator, 'clipboard')
  })
})
