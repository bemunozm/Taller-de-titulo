import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { VirtualKioskView } from './VirtualKioskView'

const apiMock = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), request: vi.fn() }))
// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const ACCESS_TOKEN = 'tok_AbC-123'
const CODE = 'K7MQ2RX9'

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: {} }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

function networkError(): AxiosError {
  return new AxiosError('Network Error', 'ERR_NETWORK', { headers: new AxiosHeaders() })
}

function sessionBody(token = 'vt-1') {
  return { visitorToken: token, expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(), condominium: { name: 'Condominio San Lorenzo' } }
}

/** Respuestas por URL: la sesión y el canje se programan por separado. */
function mockApi({ sessions, redeems }: { sessions: unknown[]; redeems: unknown[] }) {
  const sessionQueue = [...sessions]
  const redeemQueue = [...redeems]
  apiMock.post.mockImplementation(async (url: string) => {
    const queue = url === '/concierge/visitor/sessions' ? sessionQueue : redeemQueue
    const next = queue.length > 1 ? queue.shift() : queue[0]
    if (next instanceof Error) throw next
    return { data: next }
  })
}

function redeemCalls() {
  return apiMock.post.mock.calls.filter(([url]) => url === '/concierge/qr/redeem')
}

function sessionCalls() {
  return apiMock.post.mock.calls.filter(([url]) => url === '/concierge/visitor/sessions')
}

/** Historial del navegador simulado: botones atrás/adelante y la dirección actual. */
function HistoryProbe() {
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <div>
      <button type="button" onClick={() => navigate(-1)}>
        probe-atras
      </button>
      <button type="button" onClick={() => navigate(1)}>
        probe-adelante
      </button>
      <output data-testid="probe-url">{location.pathname + location.search + location.hash}</output>
    </div>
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

async function openCodeScreen(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /tengo un código de visita/i }))
  return screen.getByLabelText('Código de visita')
}

async function submitCode(user: ReturnType<typeof userEvent.setup>, code = CODE) {
  const input = await openCodeScreen(user)
  await user.type(input, code)
  await user.click(screen.getByRole('button', { name: 'Ingresar' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe('VirtualKioskView: inicio', () => {
  it('abre la sesión con el token de la dirección, sin cookie, y muestra el condominio', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    renderPage()

    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
    expect(sessionCalls()).toHaveLength(1)
    expect(apiMock.post).toHaveBeenCalledWith(
      '/concierge/visitor/sessions',
      { accessToken: ACCESS_TOKEN },
      expect.objectContaining({ withCredentials: false }),
    )
    expect(screen.getByRole('button', { name: /tengo un código de visita/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /llamar a una casa/i })).toBeInTheDocument()
  })

  it('no deja la sesión ni el token en ningún almacenamiento', async () => {
    mockApi({ sessions: [sessionBody('vt-secret')], redeems: [{ status: 'granted', access: 'pedestrian', doorOpened: true }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)
    await screen.findByText('Acceso autorizado')

    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('no manda el token a terceros: referrer sin envío y sin buscadores mientras está montada', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const { unmount } = renderPage()
    await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })

    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer')
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', expect.stringContaining('noindex'))
    unmount()
    expect(document.head.querySelector('meta[name="referrer"]')).toBeNull()
  })

  it('el aviso de privacidad es un enlace visible que no bloquea la página', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    renderPage()
    const link = await screen.findByRole('link', { name: 'Aviso de privacidad' })
    expect(link).toHaveAttribute('href', '/privacy-policy')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('un 404 al abrir la sesión: sin vigencia, sin acciones ni reintento', async () => {
    mockApi({ sessions: [httpError(404)], redeems: [] })
    renderPage()

    expect(await screen.findByText('Este código de acceso ya no está vigente')).toBeInTheDocument()
    expect(screen.getByText('Pide ayuda en portería.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /tengo un código|reintentar/i })).not.toBeInTheDocument()
    expect(sessionCalls()).toHaveLength(1)
  })

  it('sin red al abrir: mensaje claro y reintento manual', async () => {
    mockApi({ sessions: [networkError(), sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('No hay conexión. Revisa tu internet e inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText(/AxiosError|Network Error|ERR_/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
  })
})

describe('VirtualKioskView: ingreso del código', () => {
  it('agrupa XXXX-XXXX solo, ignora lo que no es del alfabeto y habilita Ingresar con 8 símbolos', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)
    const submit = screen.getByRole('button', { name: 'Ingresar' })

    expect(input).toHaveAttribute('autocapitalize', 'characters')
    expect(input).toHaveAttribute('autocomplete', 'off')
    expect(input).toHaveAttribute('autocorrect', 'off')
    expect(input).toHaveAttribute('spellcheck', 'false')
    expect(input).toHaveAttribute('inputmode', 'text')
    expect(input).toHaveAttribute('enterkeyhint', 'go')

    await user.type(input, 'k7mq')
    expect(input).toHaveValue('K7MQ')
    expect(submit).toBeDisabled()
    await user.type(input, '2')
    expect(input).toHaveValue('K7MQ-2')
    await user.type(input, 'o1rx9')
    expect(input).toHaveValue('K7MQ-2RX9')
    expect(submit).toBeEnabled()
  })

  it.each([
    ['con guion y minúsculas', 'k7mq-2rx9'],
    ['sin guion', 'K7MQ2RX9'],
    ['con espacios', ' K7MQ 2RX9 '],
    ['dentro de un mensaje', 'Código: K7MQ-2RX9'],
  ])('acepta pegar el código %s', async (_label, pasted) => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)

    await user.click(input)
    await user.paste(pasted)
    expect(input).toHaveValue('K7MQ-2RX9')
    expect(screen.getByRole('button', { name: 'Ingresar' })).toBeEnabled()
  })

  it('un texto pegado sin código legible se rechaza y lo dice', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)

    await user.click(input)
    await user.paste('Nos vemos mañana en la entrada')
    expect(input).toHaveValue('')
    expect(screen.getByText('No encontramos un código en lo que pegaste. Escríbelo a mano.')).toBeInTheDocument()
  })

  it('Enter envía el código con el header de la sesión y sin cookie', async () => {
    mockApi({ sessions: [sessionBody('vt-77')], redeems: [{ status: 'granted', access: 'pedestrian', doorOpened: true }] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)
    await user.type(input, `${CODE}{Enter}`)

    await screen.findByText('Acceso autorizado')
    expect(redeemCalls()).toEqual([
      [
        '/concierge/qr/redeem',
        { qrCode: CODE, source: 'typed' },
        expect.objectContaining({ headers: { 'X-Visitor-Token': 'vt-77' }, withCredentials: false }),
      ],
    ])
  })

  it('Enter con el código incompleto no envía nada', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)
    await user.type(input, 'K7MQ{Enter}')
    expect(redeemCalls()).toHaveLength(0)
  })
})

describe('VirtualKioskView: resultados', () => {
  it('permitido peatonal con la puerta abriéndose', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'granted', access: 'pedestrian', doorOpened: true }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('Acceso autorizado')).toBeInTheDocument()
    expect(screen.getByText('La puerta se está abriendo.')).toBeInTheDocument()
  })

  it('permitido vehicular: se abre el portón', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'granted', access: 'vehicular', doorOpened: true }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('El portón se está abriendo.')).toBeInTheDocument()
  })

  it('permitido pero la puerta no respondió: ingreso registrado y aviso a portería', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'granted', access: 'pedestrian', doorOpened: false }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('Tu ingreso quedó registrado')).toBeInTheDocument()
    expect(screen.getByText(/la puerta no respondió/i)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it.each([
    ['not_yet_valid', 'Todavía no puedes ingresar'],
    ['expired', 'Tu código venció'],
    ['already_inside', 'Tu ingreso ya quedó registrado'],
    ['no_uses_left', 'Tu código no tiene más ingresos'],
    ['host_inactive', 'No podemos autorizar tu ingreso'],
  ])('denegado %s: "%s"', async (reason, title) => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'denied', reason }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument()
  })

  it('tras un resultado, volver al inicio limpia el código escrito', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'denied', reason: 'expired' }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)
    await user.click(await screen.findByRole('button', { name: 'Volver al inicio' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
    const input = await openCodeScreen(user)
    expect(input).toHaveValue('')
  })

  it('un código inválido se queda en el campo para corregirlo', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'denied', reason: 'invalid' }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText(/Ese código no sirve/)).toBeInTheDocument()
    expect(screen.getByLabelText('Código de visita')).toHaveValue('K7MQ-2RX9')
    expect(screen.getByLabelText('Código de visita')).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('VirtualKioskView: pausa por intentos', () => {
  it('muestra la cuenta regresiva, bloquea el campo y lo libera al terminar', async () => {
    mockApi({
      sessions: [sessionBody()],
      redeems: [{ status: 'denied', reason: 'too_many_attempts', retryAfterSeconds: 2 }],
    })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('Demasiados intentos')).toBeInTheDocument()
    expect(screen.getByText('0:02')).toBeInTheDocument()
    expect(screen.getByLabelText('Código de visita')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Ingresar' })).toBeDisabled()

    await waitFor(() => expect(screen.getByText('0:01')).toBeInTheDocument(), { timeout: 2_500 })
    await waitFor(() => expect(screen.queryByText('Demasiados intentos')).not.toBeInTheDocument(), { timeout: 3_000 })
    expect(screen.getByLabelText('Código de visita')).toBeEnabled()
    // El código escrito se conserva para reintentar.
    expect(screen.getByLabelText('Código de visita')).toHaveValue('K7MQ-2RX9')
  })
})

describe('VirtualKioskView: sesión vencida y fallos', () => {
  it('ante un 401 reabre la sesión y reintenta una vez, sin que el visitante lo note', async () => {
    mockApi({
      sessions: [sessionBody('vt-1'), sessionBody('vt-2')],
      redeems: [httpError(401), { status: 'granted', access: 'pedestrian', doorOpened: true }],
    })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('Acceso autorizado')).toBeInTheDocument()
    expect(sessionCalls()).toHaveLength(2)
    expect(redeemCalls().map((call) => call[2].headers['X-Visitor-Token'])).toEqual(['vt-1', 'vt-2'])
  })

  it('si al reabrir la sesión da 404, el afiche ya no está vigente', async () => {
    mockApi({ sessions: [sessionBody('vt-1'), httpError(404)], redeems: [httpError(401)] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('Este código de acceso ya no está vigente')).toBeInTheDocument()
    expect(redeemCalls()).toHaveLength(1)
  })

  it('sin conexión al canjear: mensaje claro, código intacto y reintento manual', async () => {
    mockApi({
      sessions: [sessionBody()],
      redeems: [networkError(), { status: 'granted', access: 'pedestrian', doorOpened: true }],
    })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText('No hay conexión. Revisa tu internet e inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.getByLabelText('Código de visita')).toHaveValue('K7MQ-2RX9')
    expect(redeemCalls()).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Acceso autorizado')).toBeInTheDocument()
    expect(redeemCalls()).toHaveLength(2)
  })

  it.each([
    [429, 'Hubo muchos intentos seguidos. Intenta más tarde o pide ayuda en portería.'],
    [503, 'El servicio no está respondiendo. Inténtalo de nuevo en un momento.'],
  ])('un %i al canjear muestra un mensaje claro y no el error crudo', async (status, message) => {
    mockApi({ sessions: [sessionBody()], redeems: [httpError(status)] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)

    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByText(/status code|Request failed/i)).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled())
  })
})

describe('VirtualKioskView: botón atrás del navegador', () => {
  const back = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'probe-atras' }))
  const forward = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'probe-adelante' }))

  it('atrás desde la pantalla del código vuelve al inicio y borra lo escrito', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)
    await user.type(input, 'K7MQ')

    await back(user)
    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Código de visita')).not.toBeInTheDocument()
    // Al volver a abrir el campo, el código anterior no está.
    expect(await openCodeScreen(user)).toHaveValue('')
  })

  it('atrás desde un resultado vuelve al inicio, y adelante no lo reabre ni reenvía el canje', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'granted', access: 'pedestrian', doorOpened: true }] })
    const user = userEvent.setup()
    renderPage()
    await submitCode(user)
    await screen.findByText('Acceso autorizado')

    await back(user)
    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
    expect(screen.queryByText('Acceso autorizado')).not.toBeInTheDocument()

    await forward(user)
    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
    expect(screen.queryByText('Acceso autorizado')).not.toBeInTheDocument()
    expect(redeemCalls()).toHaveLength(1)
  })

  it('adelante hacia el paso del código no envía nada y lo deja vacío', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)
    await user.type(input, CODE)
    await back(user)
    await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })

    await forward(user)
    expect(await screen.findByRole('textbox')).toHaveValue('')
    expect(redeemCalls()).toHaveLength(0)
  })

  it('el código y el resultado nunca van en la dirección', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [{ status: 'granted', access: 'pedestrian', doorOpened: true }] })
    const user = userEvent.setup()
    renderPage()
    const input = await openCodeScreen(user)
    await user.type(input, CODE)
    expect(screen.getByTestId('probe-url')).toHaveTextContent(`/acceso/${ACCESS_TOKEN}`)
    await user.click(screen.getByRole('button', { name: 'Ingresar' }))
    await screen.findByText('Acceso autorizado')

    const url = screen.getByTestId('probe-url').textContent ?? ''
    expect(url).toBe(`/acceso/${ACCESS_TOKEN}`)
    expect(url).not.toContain(CODE)
  })

  it('el botón Volver de la pantalla del código retrocede una entrada', async () => {
    mockApi({ sessions: [sessionBody()], redeems: [] })
    const user = userEvent.setup()
    renderPage()
    await openCodeScreen(user)
    await user.click(screen.getByRole('button', { name: 'Volver' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Condominio San Lorenzo' })).toBeInTheDocument()
  })
})
