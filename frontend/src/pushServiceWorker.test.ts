import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import swSource from '../public/sw.js?raw'

const ORIGIN = 'https://vigilia.test'

type Listener = (event: unknown) => void

interface FakeClient {
  url: string
  focused: boolean
  visibilityState: string
  focus: ReturnType<typeof vi.fn>
  navigate: ReturnType<typeof vi.fn>
  postMessage: ReturnType<typeof vi.fn>
}

interface ClientOptions {
  url?: string
  focused?: boolean
  visible?: boolean
  /** La página contesta por el canal (tiene el listener de la app). */
  acknowledges?: boolean
  navigateFails?: boolean
  focusFails?: boolean
}

function makeClient({
  url = `${ORIGIN}/dashboard`,
  focused = false,
  visible = false,
  acknowledges = true,
  navigateFails = false,
  focusFails = false,
}: ClientOptions = {}): FakeClient {
  const client: FakeClient = {
    url,
    focused,
    visibilityState: visible ? 'visible' : 'hidden',
    focus: vi.fn(async () => {
      if (focusFails) throw new Error('no se puede enfocar')
      return client
    }),
    navigate: vi.fn(async () => {
      if (navigateFails) throw new Error('no controlada')
      return client
    }),
    postMessage: vi.fn((_message: unknown, transfer?: MessagePort[]) => {
      if (acknowledges && transfer?.[0]) transfer[0].postMessage('ok')
    }),
  }
  return client
}

interface FakeNotification {
  close: ReturnType<typeof vi.fn>
  data: unknown
}

function setup(clients: FakeClient[] = []) {
  const listeners = new Map<string, Listener>()
  const showNotification = vi.fn(async () => undefined)
  const subscribe = vi.fn(async () => ({}))
  const swSelf = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: Listener) => {
      listeners.set(type, listener)
    },
    skipWaiting: vi.fn(async () => undefined),
    clients: {
      claim: vi.fn(async () => undefined),
      matchAll: vi.fn(async () => clients),
      openWindow: vi.fn(async () => null),
    },
    registration: { showNotification, pushManager: { subscribe } },
  }
  new Function('self', swSource)(swSelf)

  /** Dispara un evento con `waitUntil` y espera lo que el service worker dejó pendiente. */
  async function dispatch(type: string, event: Record<string, unknown>): Promise<void> {
    let pending: Promise<unknown> = Promise.resolve()
    const listener = listeners.get(type)
    if (!listener) throw new Error(`sin listener de ${type}`)
    listener({ ...event, waitUntil: (promise: Promise<unknown>) => (pending = promise) })
    await pending
  }

  /** `payload`: objeto, `'invalid'` (JSON roto) o `null` (sin datos). */
  async function push(payload: unknown): Promise<void> {
    const data =
      payload === null
        ? null
        : {
            json: () => {
              if (payload === 'invalid') throw new SyntaxError('JSON roto')
              return payload
            },
          }
    await dispatch('push', { data })
  }

  async function click(notificationData: unknown): Promise<FakeNotification> {
    const notification: FakeNotification = { close: vi.fn(), data: notificationData }
    await dispatch('notificationclick', { notification })
    return notification
  }

  function lastNotification(): { title: string; options: Record<string, unknown> } {
    const call = showNotification.mock.calls.at(-1) as unknown as [string, Record<string, unknown>]
    return { title: call[0], options: call[1] }
  }

  return { swSelf, listeners, showNotification, subscribe, dispatch, push, click, lastNotification }
}

const NEEDS_RESPONSE = {
  v: 1,
  title: 'Hay un vehículo esperando en el portón',
  body: 'Abre Vigilia para decidir si entra.',
  tag: 'vehicle.pending:abc',
  url: '/traceability/2f6c7f5e',
  notificationId: '5d0f1c2e-1111-4222-8333-444455556666',
  eventKey: 'vehicle.pending',
  urgency: 'needs-response',
  expiresAt: '2026-12-09T15:02:00.000Z',
  sentAt: '2026-12-09T15:00:01.000Z',
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-12-09T15:00:30.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('sw.js: ciclo de vida y alcance', () => {
  it('toma el control enseguida (no hay caché que pueda servir archivos viejos)', async () => {
    const { swSelf, dispatch } = setup()

    await dispatch('install', {})
    await dispatch('activate', {})

    expect(swSelf.skipWaiting).toHaveBeenCalledTimes(1)
    expect(swSelf.clients.claim).toHaveBeenCalledTimes(1)
  })

  it('no intercepta peticiones: sin manejador fetch ni uso de caché', () => {
    const { listeners } = setup()

    expect(listeners.has('fetch')).toBe(false)
    expect([...listeners.keys()].sort()).toEqual(
      ['activate', 'install', 'message', 'notificationclick', 'push', 'pushsubscriptionchange'].sort(),
    )
    expect(swSource).not.toMatch(/\bcaches\b/)
  })

  it('declara su versión y la entrega a quien la pide, por el canal que la página mandó', async () => {
    const { listeners } = setup()
    const reply = vi.fn()

    listeners.get('message')?.({ data: { type: 'vigilia:get-version' }, ports: [{ postMessage: reply }], source: null })

    expect(reply).toHaveBeenCalledWith({ type: 'vigilia:version', version: expect.stringMatching(/^\d+\.\d+\.\d+$/) })
  })

  it('sin canal responde directo a quien preguntó, e ignora mensajes ajenos', () => {
    const { listeners } = setup()
    const source = { postMessage: vi.fn() }

    listeners.get('message')?.({ data: { type: 'vigilia:get-version' }, ports: [], source })
    listeners.get('message')?.({ data: { type: 'otra-cosa' }, ports: [], source })
    listeners.get('message')?.({ data: null, ports: [], source })

    expect(source.postMessage).toHaveBeenCalledTimes(1)
  })
})

describe('sw.js: push muestra siempre un aviso visible', () => {
  it('con todos los datos: título y texto genéricos, etiqueta, iconos y destino a la bandeja', async () => {
    const { push, showNotification, lastNotification } = setup()

    await push(NEEDS_RESPONSE)

    expect(showNotification).toHaveBeenCalledTimes(1)
    const { title, options } = lastNotification()
    expect(title).toBe('Hay un vehículo esperando en el portón')
    expect(options).toMatchObject({
      body: 'Abre Vigilia para decidir si entra.',
      tag: 'vehicle.pending:abc',
      renotify: true,
      icon: '/icons/pwa-192.png',
      badge: '/icons/badge-96.png',
      lang: 'es-CL',
      requireInteraction: true,
      timestamp: Date.parse('2026-12-09T15:00:01.000Z'),
      data: {
        url: '/notifications?item=5d0f1c2e-1111-4222-8333-444455556666',
        notificationId: '5d0f1c2e-1111-4222-8333-444455556666',
        eventKey: 'vehicle.pending',
        expired: false,
      },
    })
    expect(options.silent).toBeUndefined()
  })

  it('un aviso informativo no exige interacción ni vibra', async () => {
    const { push, lastNotification } = setup()

    await push({ ...NEEDS_RESPONSE, urgency: 'info', expiresAt: undefined })

    const { options } = lastNotification()
    expect(options.requireInteraction).toBeUndefined()
    expect(options.vibrate).toBeUndefined()
  })

  it('sin notificationId (la persona apagó "Dentro de Vigilia") abre la ruta propia del evento', async () => {
    const { push, lastNotification } = setup()

    await push({ ...NEEDS_RESPONSE, notificationId: null })

    expect(lastNotification().options.data).toMatchObject({ url: '/traceability/2f6c7f5e', notificationId: null })
  })

  it.each([
    ['https://evil.example/robo'],
    ['//evil.example/robo'],
    ['/\\evil.example'],
    ['javascript:alert(1)'],
    ['/digital-concierge'],
    ['/digital-concierge/panel'],
    [42],
    [undefined],
  ])('un destino no permitido (%j) se reemplaza por la bandeja de avisos', async (url) => {
    const { push, lastNotification } = setup()

    await push({ ...NEEDS_RESPONSE, notificationId: null, url })

    expect(lastNotification().options.data).toMatchObject({ url: '/notifications' })
  })

  it('sin datos (push vacío) y con JSON roto igual muestra un aviso genérico: nunca uno invisible', async () => {
    const { push, showNotification, lastNotification } = setup()

    await push(null)
    expect(lastNotification()).toMatchObject({ title: 'Vigilia', options: { body: 'Abre Vigilia para ver qué pasó.' } })

    await push('invalid')
    expect(lastNotification()).toMatchObject({ title: 'Vigilia' })
    expect(showNotification).toHaveBeenCalledTimes(2)
  })

  it('un aviso sin etiqueta no colapsa con otros (no se inventa una)', async () => {
    const { push, lastNotification } = setup()

    await push({ title: 'Algo pasó', body: 'Abre Vigilia.' })

    const { options } = lastNotification()
    expect(options.tag).toBeUndefined()
    expect(options.renotify).toBeUndefined()
  })

  it('recorta textos excesivos y descarta campos con tipos inválidos', async () => {
    const { push, lastNotification } = setup()

    await push({ title: 'T'.repeat(500), body: { raro: true }, tag: 7, sentAt: 'no-es-fecha', expiresAt: 'tampoco' })

    const { title, options } = lastNotification()
    expect(title).toHaveLength(120)
    expect(options.body).toBe('Abre Vigilia para ver qué pasó.')
    expect(options.tag).toBeUndefined()
    expect(options.timestamp).toBeUndefined()
    expect(options.data).toMatchObject({ expired: false })
  })
})

describe('sw.js: visita esperando aprobación (intercom.call), el aviso más prioritario', () => {
  const CALL = {
    v: 1,
    title: 'Visita esperando en la entrada',
    body: 'Ana Rojas quiere ingresar, en vehículo. Toca para aprobar o rechazar.',
    tag: 'intercom.call:abc123',
    url: '/notifications?item=5d0f1c2e-1111-4222-8333-444455556666',
    notificationId: '5d0f1c2e-1111-4222-8333-444455556666',
    eventKey: 'intercom.call',
    urgency: 'needs-response',
    expiresAt: '2026-12-09T15:05:00.000Z',
    sentAt: '2026-12-09T15:00:01.000Z',
  }

  it('queda fija, vuelve a sonar sin apilarse, vibra notorio, con sonido y la acción "Ver y decidir"', async () => {
    const { push, lastNotification } = setup()

    await push(CALL)

    const { title, options } = lastNotification()
    expect(title).toBe('Visita esperando en la entrada')
    expect(options).toMatchObject({
      body: 'Ana Rojas quiere ingresar, en vehículo. Toca para aprobar o rechazar.',
      tag: 'intercom.call:abc123',
      renotify: true,
      requireInteraction: true,
      silent: false,
      vibrate: [400, 150, 400, 150, 800],
      actions: [{ action: 'open', title: 'Ver y decidir' }],
      icon: '/icons/pwa-192.png',
      badge: '/icons/badge-96.png',
      data: {
        url: '/notifications?item=5d0f1c2e-1111-4222-8333-444455556666',
        eventKey: 'intercom.call',
        expiresAt: '2026-12-09T15:05:00.000Z',
        expired: false,
      },
    })
  })

  it('no hay acción de aprobar ni rechazar desde el aviso: solo abrir la app', async () => {
    const { push, lastNotification } = setup()

    await push(CALL)

    const actions = lastNotification().options.actions as Array<{ action: string }>
    expect(actions.map((action) => action.action)).toEqual(['open'])
  })

  it('tocar "Ver y decidir" abre la tarjeta de esa solicitud', async () => {
    const { dispatch, swSelf } = setup([])
    const notification = { close: vi.fn(), data: { url: CALL.url } }

    await dispatch('notificationclick', { notification, action: 'open' })

    expect(notification.close).toHaveBeenCalled()
    expect(swSelf.clients.openWindow).toHaveBeenCalledWith(CALL.url)
  })

  it('vencida: igual que el resto (discreta, sin sonido, sin acciones ni vibración)', async () => {
    const { push, lastNotification } = setup()
    vi.setSystemTime(new Date('2026-12-09T15:06:00.000Z'))

    await push(CALL)

    const { title, options } = lastNotification()
    expect(title).toBe('Aviso vencido')
    expect(options.silent).toBe(true)
    expect(options.actions).toBeUndefined()
    expect(options.vibrate).toBeUndefined()
    expect(options.requireInteraction).toBeUndefined()
  })

  it('los demás avisos que piden respuesta no cambian (sin acciones, vibración corta)', async () => {
    const { push, lastNotification } = setup()

    await push(NEEDS_RESPONSE)

    const { options } = lastNotification()
    expect(options.actions).toBeUndefined()
    expect(options.vibrate).toEqual([200, 100, 200])
    expect(options.silent).toBeUndefined()
  })
})

describe('sw.js: avisos vencidos', () => {
  it('un aviso cuya espera ya venció NO se omite (iOS revoca el permiso): se muestra como vencido y sin sonido', async () => {
    const { push, showNotification, lastNotification } = setup()
    vi.setSystemTime(new Date('2026-12-09T15:03:00.000Z'))

    await push(NEEDS_RESPONSE)

    expect(showNotification).toHaveBeenCalledTimes(1)
    const { title, options } = lastNotification()
    expect(title).toBe('Aviso vencido')
    expect(options.body).toBe('La espera de este aviso ya terminó. Abre Vigilia para ver qué pasó.')
    expect(options.silent).toBe(true)
    expect(options.requireInteraction).toBeUndefined()
    expect(options.vibrate).toBeUndefined()
    // Reemplaza al aviso pendiente de la misma etiqueta, sin volver a sonar.
    expect(options.tag).toBe('vehicle.pending:abc')
    expect(options.renotify).toBe(false)
    expect(options.data).toMatchObject({ expired: true })
    // El texto vencido no repite el del llamado original.
    expect(JSON.stringify(options)).not.toContain('decidir si entra')
  })

  it('justo en el instante de vencer ya cuenta como vencido; un segundo antes, no', async () => {
    const { push, lastNotification } = setup()

    vi.setSystemTime(new Date('2026-12-09T15:01:59.000Z'))
    await push(NEEDS_RESPONSE)
    expect(lastNotification().title).toBe('Hay un vehículo esperando en el portón')

    vi.setSystemTime(new Date('2026-12-09T15:02:00.000Z'))
    await push(NEEDS_RESPONSE)
    expect(lastNotification().title).toBe('Aviso vencido')
  })

  it('un aviso sin expiresAt nunca se considera vencido', async () => {
    const { push, lastNotification } = setup()
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'))

    await push({ ...NEEDS_RESPONSE, expiresAt: undefined })

    expect(lastNotification().title).toBe('Hay un vehículo esperando en el portón')
  })
})

describe('sw.js: notificationclick', () => {
  const DATA = { url: '/notifications?item=abc', notificationId: 'abc' }

  it('cierra el aviso y, sin ventanas abiertas, abre una nueva en la ruta', async () => {
    const { click, swSelf } = setup([])

    const notification = await click(DATA)

    expect(notification.close).toHaveBeenCalled()
    expect(swSelf.clients.openWindow).toHaveBeenCalledWith('/notifications?item=abc')
  })

  it('con Vigilia abierta: la enfoca y le pide navegar por su router (sin recargar)', async () => {
    vi.useRealTimers()
    const client = makeClient({ focused: true, visible: true })
    const { click, swSelf } = setup([client])

    await click(DATA)

    expect(client.focus).toHaveBeenCalled()
    expect(client.postMessage).toHaveBeenCalledWith(
      { type: 'vigilia:navigate', path: '/notifications?item=abc' },
      [expect.anything()],
    )
    expect(client.navigate).not.toHaveBeenCalled()
    expect(swSelf.clients.openWindow).not.toHaveBeenCalled()
  })

  it('si la página no contesta (versión vieja sin listener), la lleva a la ruta recargándola', async () => {
    const client = makeClient({ acknowledges: false })
    const { click, swSelf } = setup([client])

    const pending = click(DATA)
    await vi.advanceTimersByTimeAsync(700)
    await pending

    expect(client.navigate).toHaveBeenCalledWith('/notifications?item=abc')
    expect(swSelf.clients.openWindow).not.toHaveBeenCalled()
  })

  it('si tampoco puede navegarla, abre una ventana nueva', async () => {
    const client = makeClient({ acknowledges: false, navigateFails: true })
    const { click, swSelf } = setup([client])

    const pending = click(DATA)
    await vi.advanceTimersByTimeAsync(700)
    await pending

    expect(swSelf.clients.openWindow).toHaveBeenCalledWith('/notifications?item=abc')
  })

  it('si no deja enfocar, igual intenta llevarla a la ruta', async () => {
    vi.useRealTimers()
    const client = makeClient({ focusFails: true })
    const { click } = setup([client])

    await click(DATA)

    expect(client.postMessage).toHaveBeenCalled()
  })

  it('prefiere la ventana enfocada, luego la visible, y nunca usa el kiosko ni otro origen', async () => {
    vi.useRealTimers()
    const kiosk = makeClient({ url: `${ORIGIN}/digital-concierge`, focused: true })
    const foreign = makeClient({ url: 'https://otro.example/dashboard', focused: true })
    const hidden = makeClient({ url: `${ORIGIN}/visits` })
    const visible = makeClient({ url: `${ORIGIN}/cameras`, visible: true })
    const { click } = setup([kiosk, foreign, hidden, visible])

    await click(DATA)

    expect(visible.postMessage).toHaveBeenCalled()
    expect(hidden.postMessage).not.toHaveBeenCalled()
    expect(kiosk.postMessage).not.toHaveBeenCalled()
    expect(foreign.postMessage).not.toHaveBeenCalled()
  })

  it('con solo el kiosko abierto, abre una ventana nueva en vez de usar el kiosko', async () => {
    const kiosk = makeClient({ url: `${ORIGIN}/digital-concierge/panel`, focused: true })
    const { click, swSelf } = setup([kiosk])

    await click(DATA)

    expect(kiosk.focus).not.toHaveBeenCalled()
    expect(swSelf.clients.openWindow).toHaveBeenCalledWith('/notifications?item=abc')
  })

  it('un destino manipulado en el aviso se ignora: abre la bandeja', async () => {
    const { click, swSelf } = setup([])

    await click({ url: 'https://evil.example/x' })
    await click(null)

    expect(swSelf.clients.openWindow).toHaveBeenNthCalledWith(1, '/notifications')
    expect(swSelf.clients.openWindow).toHaveBeenNthCalledWith(2, '/notifications')
  })
})

describe('sw.js: pushsubscriptionchange', () => {
  const KEY = new Uint8Array([4, 1, 2, 3]).buffer

  it('renueva la suscripción con la misma clave y avisa a la app abierta para que registre el equipo', async () => {
    const client = makeClient()
    const kiosk = makeClient({ url: `${ORIGIN}/digital-concierge` })
    const { dispatch, subscribe } = setup([client, kiosk])

    await dispatch('pushsubscriptionchange', { oldSubscription: { options: { applicationServerKey: KEY } } })

    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: KEY })
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'vigilia:push-subscription-changed', renewed: true })
    expect(kiosk.postMessage).not.toHaveBeenCalled()
  })

  it('si el navegador ya entregó la suscripción nueva, no vuelve a suscribir', async () => {
    const client = makeClient()
    const { dispatch, subscribe } = setup([client])

    await dispatch('pushsubscriptionchange', { newSubscription: {}, oldSubscription: null })

    expect(subscribe).not.toHaveBeenCalled()
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'vigilia:push-subscription-changed', renewed: true })
  })

  it('si no se puede renovar lo informa (renewed: false) sin lanzar', async () => {
    const client = makeClient()
    const { dispatch, subscribe } = setup([client])
    subscribe.mockRejectedValueOnce(new Error('denegado'))

    await dispatch('pushsubscriptionchange', { oldSubscription: { options: { applicationServerKey: KEY } } })

    expect(client.postMessage).toHaveBeenCalledWith({ type: 'vigilia:push-subscription-changed', renewed: false })
  })
})
