import { act, screen, waitFor } from '@testing-library/react'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PwaRuntime } from './PwaRuntime'

vi.mock('./PushInvitation', () => ({ PushInvitation: () => <div data-testid="push-invitation" /> }))

const badge = vi.hoisted(() => ({ useAppBadge: vi.fn() }))
vi.mock('@/hooks/useAppBadge', () => badge)

const auth = vi.hoisted(() => ({ user: { id: 'user-1' } as { id: string } | undefined }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: auth.user }) }))

const pushApi = vi.hoisted(() => ({ getPushConfig: vi.fn() }))
vi.mock('@/api/PushAPI', () => pushApi)

const session = vi.hoisted(() => ({ syncThisDevice: vi.fn() }))
vi.mock('@/services/pushDeviceSession', () => session)

const client = vi.hoisted(() => ({
  canUseServiceWorker: vi.fn(),
  registerAppServiceWorker: vi.fn(),
  getBrowserPermission: vi.fn(),
  getCurrentSubscription: vi.fn(),
}))
vi.mock('@/services/pushClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/pushClient')>()),
  ...client,
}))

type MessageListener = (event: MessageEvent<unknown>) => void
let listeners: Set<MessageListener>

function Where() {
  const { pathname, search } = useLocation()
  return <output data-testid="where">{pathname + search}</output>
}

function renderRuntime(route = '/dashboard') {
  return renderWithProviders(
    <>
      <PwaRuntime />
      <Where />
    </>,
    { route },
  )
}

/** Un mensaje del service worker, con un canal por el que la app contesta. */
function sendFromServiceWorker(data: unknown) {
  const channel = new MessageChannel()
  const ack = vi.fn()
  channel.port1.onmessage = () => ack()
  act(() => {
    listeners.forEach((listener) => listener(new MessageEvent('message', { data, ports: [channel.port2] })))
  })
  return { ack, channel }
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.user = { id: 'user-1' }
  listeners = new Set()
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (_type: string, listener: MessageListener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: MessageListener) => listeners.delete(listener),
    },
  })
  client.canUseServiceWorker.mockReturnValue(true)
  client.registerAppServiceWorker.mockResolvedValue({})
  client.getBrowserPermission.mockReturnValue('default')
  client.getCurrentSubscription.mockResolvedValue(null)
  pushApi.getPushConfig.mockResolvedValue({ enabled: true, publicKey: 'clave' })
  session.syncThisDevice.mockResolvedValue(null)
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  vi.useRealTimers()
})

describe('PwaRuntime: kiosko', () => {
  it('no hace nada en las rutas del kiosko: ni service worker, ni mensajes, ni invitación, ni insignia', () => {
    renderRuntime('/digital-concierge')

    expect(screen.queryByTestId('push-invitation')).toBeNull()
    expect(badge.useAppBadge).not.toHaveBeenCalled()
    expect(client.registerAppServiceWorker).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })
})

describe('PwaRuntime: registro del service worker', () => {
  it('lo registra ya cargada la página y con sesión, sin bloquear el arranque (con una espera)', () => {
    vi.useFakeTimers()
    renderRuntime()

    expect(client.registerAppServiceWorker).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1600)
    })
    expect(client.registerAppServiceWorker).toHaveBeenCalledTimes(1)
  })

  it('sin sesión no lo registra', () => {
    vi.useFakeTimers()
    auth.user = undefined
    renderRuntime()

    act(() => {
      vi.advanceTimersByTime(3000)
    })

    expect(client.registerAppServiceWorker).not.toHaveBeenCalled()
  })

  it('si el navegador no puede (sin HTTPS o sin soporte) no intenta nada', () => {
    vi.useFakeTimers()
    client.canUseServiceWorker.mockReturnValue(false)
    renderRuntime()

    act(() => {
      vi.advanceTimersByTime(3000)
    })

    expect(client.registerAppServiceWorker).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })

  it('si se desmonta antes de la espera, cancela el registro', () => {
    vi.useFakeTimers()
    const { unmount } = renderRuntime()

    unmount()
    act(() => {
      vi.advanceTimersByTime(3000)
    })

    expect(client.registerAppServiceWorker).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })
})

describe('PwaRuntime: tocar un aviso con la app abierta', () => {
  it('lleva a la app a la ruta del aviso por su router y le contesta al service worker', async () => {
    renderRuntime('/visits')

    const { ack } = sendFromServiceWorker({ type: 'vigilia:navigate', path: '/notifications?item=abc' })

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/notifications?item=abc'))
    await waitFor(() => expect(ack).toHaveBeenCalled())
  })

  it.each([
    ['otro origen', 'https://evil.example/x'],
    ['sin barra inicial', 'notifications'],
    ['el kiosko', '/digital-concierge'],
    ['no es texto', 42],
  ])('una ruta no permitida (%s) no navega ni se da por atendida', async (_name, path) => {
    renderRuntime('/visits')

    const { ack } = sendFromServiceWorker({ type: 'vigilia:navigate', path })

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.getByTestId('where')).toHaveTextContent('/visits')
    expect(ack).not.toHaveBeenCalled()
  })

  it('ignora mensajes que no reconoce', () => {
    renderRuntime('/visits')

    sendFromServiceWorker(null)
    sendFromServiceWorker('texto')
    sendFromServiceWorker({ type: 'otra-cosa' })

    expect(screen.getByTestId('where')).toHaveTextContent('/visits')
    expect(session.syncThisDevice).not.toHaveBeenCalled()
  })
})

describe('PwaRuntime: equipo con avisos', () => {
  it('si el navegador renovó la suscripción, vuelve a registrar el equipo', async () => {
    renderRuntime()

    sendFromServiceWorker({ type: 'vigilia:push-subscription-changed', renewed: true })

    await waitFor(() => expect(session.syncThisDevice).toHaveBeenCalledTimes(1))
  })

  it('una falla al volver a registrar no rompe la app', async () => {
    session.syncThisDevice.mockRejectedValue(new Error('sin red'))
    renderRuntime()

    sendFromServiceWorker({ type: 'vigilia:push-subscription-changed', renewed: true })

    await waitFor(() => expect(session.syncThisDevice).toHaveBeenCalled())
    expect(screen.getByTestId('where')).toBeInTheDocument()
  })

  it('en cada apertura, con permiso y suscripción, avisa al servidor que este equipo sigue vivo (y lo pasa a la persona actual)', async () => {
    client.getBrowserPermission.mockReturnValue('granted')
    client.getCurrentSubscription.mockResolvedValue({ endpoint: 'https://push.test/abc' })

    const { rerender } = renderRuntime()

    await waitFor(() => expect(session.syncThisDevice).toHaveBeenCalledTimes(1))
    // Una sola vez por persona y apertura, aunque la pantalla se vuelva a dibujar.
    rerender(
      <>
        <PwaRuntime />
        <Where />
      </>,
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(session.syncThisDevice).toHaveBeenCalledTimes(1)
  })

  it('si entra otra persona en el mismo equipo, el equipo se registra para ella', async () => {
    client.getBrowserPermission.mockReturnValue('granted')
    client.getCurrentSubscription.mockResolvedValue({ endpoint: 'https://push.test/abc' })
    const { rerender } = renderRuntime()
    await waitFor(() => expect(session.syncThisDevice).toHaveBeenCalledTimes(1))

    auth.user = { id: 'user-2' }
    rerender(
      <>
        <PwaRuntime />
        <Where />
      </>,
    )

    await waitFor(() => expect(session.syncThisDevice).toHaveBeenCalledTimes(2))
  })

  it.each([
    ['sin permiso concedido', () => client.getBrowserPermission.mockReturnValue('default')],
    ['sin suscripción en este navegador', () => client.getCurrentSubscription.mockResolvedValue(null)],
    ['con el canal apagado en el servidor', () => pushApi.getPushConfig.mockResolvedValue({ enabled: false, publicKey: null })],
  ])('%s: no registra nada', async (_name, arrange) => {
    client.getBrowserPermission.mockReturnValue('granted')
    client.getCurrentSubscription.mockResolvedValue({ endpoint: 'https://push.test/abc' })
    arrange()

    renderRuntime()

    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(session.syncThisDevice).not.toHaveBeenCalled()
  })

  it('si el servidor no responde, lo intenta de nuevo la próxima vez y no rompe nada', async () => {
    client.getBrowserPermission.mockReturnValue('granted')
    client.getCurrentSubscription.mockResolvedValue({ endpoint: 'https://push.test/abc' })
    pushApi.getPushConfig.mockRejectedValue(new Error('sin red'))

    renderRuntime()

    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(session.syncThisDevice).not.toHaveBeenCalled()
  })
})

describe('PwaRuntime: partes que monta', () => {
  it('con sesión monta la invitación y la insignia; sin sesión, ninguna invitación', () => {
    const { unmount } = renderRuntime()
    expect(screen.getByTestId('push-invitation')).toBeInTheDocument()
    expect(badge.useAppBadge).toHaveBeenCalled()
    unmount()

    auth.user = undefined
    renderRuntime()
    expect(screen.queryByTestId('push-invitation')).toBeNull()
  })
})
