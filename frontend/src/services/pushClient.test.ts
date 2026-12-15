import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APP_SERVICE_WORKER_URL,
  closeSystemNotifications,
  getBrowserPermission,
  getCurrentSubscription,
  getPushRegistration,
  getServiceWorkerVersion,
  registerAppServiceWorker,
  subscribeToPush,
  unsubscribeFromPush,
} from './pushClient'

/** Clave P-256 sin comprimir de prueba (65 bytes, empieza con 0x04) en base64url. */
function keyBytes(seed: number): Uint8Array {
  const bytes = new Uint8Array(65)
  bytes[0] = 4
  for (let index = 1; index < bytes.length; index += 1) bytes[index] = (index * seed) % 256
  return bytes
}
const KEY_A = keyBytes(3)
const KEY_B = keyBytes(5)
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

interface FakeSubscription {
  endpoint: string
  options: { applicationServerKey: ArrayBuffer | null }
  unsubscribe: ReturnType<typeof vi.fn>
}

function makeSubscription(key: Uint8Array | null, endpoint = 'https://push.test/abc'): FakeSubscription {
  return {
    endpoint,
    options: { applicationServerKey: key ? new Uint8Array(key).buffer : null },
    unsubscribe: vi.fn(async () => true),
  }
}

interface Harness {
  register: ReturnType<typeof vi.fn>
  getRegistration: ReturnType<typeof vi.fn>
  pushManager: { getSubscription: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> }
  registration: { pushManager: Harness['pushManager']; active: { postMessage: ReturnType<typeof vi.fn> } | null }
}

function installServiceWorker(existing: FakeSubscription | null = null): Harness {
  const pushManager = {
    getSubscription: vi.fn(async () => existing),
    subscribe: vi.fn(async () => makeSubscription(KEY_A)),
  }
  const registration: Harness['registration'] = { pushManager, active: { postMessage: vi.fn() } }
  const register = vi.fn(async () => registration)
  const getRegistration = vi.fn(async () => registration)
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, getRegistration, ready: Promise.resolve(registration) },
  })
  return { register, getRegistration, pushManager, registration }
}

function setSecureContext(value: boolean) {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value })
}

beforeEach(() => {
  setSecureContext(true)
  window.history.pushState({}, '', '/dashboard')
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('registerAppServiceWorker', () => {
  it('registra /sw.js con alcance "/" y sin usar el caché HTTP para el script', async () => {
    const harness = installServiceWorker()

    await expect(registerAppServiceWorker()).resolves.toBe(harness.registration)

    expect(harness.register).toHaveBeenCalledWith(APP_SERVICE_WORKER_URL, { scope: '/', updateViaCache: 'none' })
  })

  it('nunca lo registra desde las rutas del kiosko (tiene su propio service worker)', async () => {
    const harness = installServiceWorker()
    window.history.pushState({}, '', '/digital-concierge')

    await expect(registerAppServiceWorker()).resolves.toBeNull()
    expect(harness.register).not.toHaveBeenCalled()
  })

  it('sin conexión segura o sin soporte devuelve null sin lanzar', async () => {
    const harness = installServiceWorker()
    setSecureContext(false)
    await expect(registerAppServiceWorker()).resolves.toBeNull()
    expect(harness.register).not.toHaveBeenCalled()

    setSecureContext(true)
    Reflect.deleteProperty(navigator, 'serviceWorker')
    await expect(registerAppServiceWorker()).resolves.toBeNull()
  })

  it('un registro rechazado no rompe la app', async () => {
    const harness = installServiceWorker()
    harness.register.mockRejectedValueOnce(new Error('SecurityError'))

    await expect(registerAppServiceWorker()).resolves.toBeNull()
  })
})

describe('getPushRegistration', () => {
  it('entrega la registración ya activa', async () => {
    const harness = installServiceWorker()

    await expect(getPushRegistration()).resolves.toBe(harness.registration)
  })

  it('sin posibilidad de registrar, falla con un mensaje en español', async () => {
    setSecureContext(false)
    installServiceWorker()

    await expect(getPushRegistration()).rejects.toThrow(/no puede recibir avisos/i)
  })

  it('si el service worker nunca queda activo, se rinde en vez de esperar para siempre', async () => {
    vi.useFakeTimers()
    const harness = installServiceWorker()
    Object.defineProperty(navigator.serviceWorker, 'ready', { configurable: true, value: new Promise(() => undefined) })
    expect(harness.register).not.toHaveBeenCalled()

    const pending = getPushRegistration()
    const assertion = expect(pending).rejects.toThrow(/tardaron demasiado/i)
    await vi.advanceTimersByTimeAsync(10_500)
    await assertion
  })
})

describe('getCurrentSubscription / getBrowserPermission', () => {
  it('lee la suscripción de este navegador, o null si no hay', async () => {
    const subscription = makeSubscription(KEY_A)
    installServiceWorker(subscription)
    await expect(getCurrentSubscription()).resolves.toBe(subscription)

    installServiceWorker(null)
    await expect(getCurrentSubscription()).resolves.toBeNull()
  })

  it('nunca lanza: sin soporte o con el navegador fallando devuelve null', async () => {
    await expect(getCurrentSubscription()).resolves.toBeNull()

    const harness = installServiceWorker()
    harness.getRegistration.mockRejectedValue(new Error('boom'))
    await expect(getCurrentSubscription()).resolves.toBeNull()
  })

  it('el permiso es "unsupported" donde no existe Notification', () => {
    expect(getBrowserPermission()).toBe('unsupported')

    vi.stubGlobal('Notification', { permission: 'granted' })
    expect(getBrowserPermission()).toBe('granted')
  })
})

describe('subscribeToPush', () => {
  it('si el navegador rechaza la suscripción, el mensaje es en español y sin términos técnicos', async () => {
    const harness = installServiceWorker()
    harness.pushManager.subscribe.mockRejectedValue(new Error('Registration failed - permission denied'))
    await expect(subscribeToPush(base64url(KEY_A))).rejects.toThrow(/no pudo activar los avisos/)
  })

  it('suscribe con la clave del servidor y userVisibleOnly', async () => {
    const harness = installServiceWorker()

    await subscribeToPush(base64url(KEY_A))

    const [options] = harness.pushManager.subscribe.mock.calls[0] as [{ userVisibleOnly: boolean; applicationServerKey: Uint8Array }]
    expect(options.userVisibleOnly).toBe(true)
    expect(Array.from(options.applicationServerKey)).toEqual(Array.from(KEY_A))
  })

  it('si ya hay una suscripción con la misma clave, la reutiliza (no crea otra)', async () => {
    const existing = makeSubscription(KEY_A)
    const harness = installServiceWorker(existing)

    await expect(subscribeToPush(base64url(KEY_A))).resolves.toBe(existing)

    expect(harness.pushManager.subscribe).not.toHaveBeenCalled()
    expect(existing.unsubscribe).not.toHaveBeenCalled()
  })

  it('si el servidor cambió su clave, cancela la suscripción vieja y crea una nueva', async () => {
    const existing = makeSubscription(KEY_A)
    const harness = installServiceWorker(existing)

    await subscribeToPush(base64url(KEY_B))

    expect(existing.unsubscribe).toHaveBeenCalledTimes(1)
    expect(harness.pushManager.subscribe).toHaveBeenCalledTimes(1)
  })

  it('una clave inválida falla antes de tocar el navegador', async () => {
    const harness = installServiceWorker()

    await expect(subscribeToPush('no-es-una-clave')).rejects.toThrow()
    expect(harness.register).not.toHaveBeenCalled()
  })
})

describe('unsubscribeFromPush', () => {
  it('cancela la suscripción local y lo informa', async () => {
    const subscription = makeSubscription(KEY_A)
    installServiceWorker(subscription)

    await expect(unsubscribeFromPush()).resolves.toBe(true)
    expect(subscription.unsubscribe).toHaveBeenCalled()
  })

  it('sin suscripción devuelve false; si el navegador falla, también, sin lanzar', async () => {
    installServiceWorker(null)
    await expect(unsubscribeFromPush()).resolves.toBe(false)

    const subscription = makeSubscription(KEY_A)
    subscription.unsubscribe.mockRejectedValue(new Error('boom'))
    installServiceWorker(subscription)
    await expect(unsubscribeFromPush()).resolves.toBe(false)
  })
})

describe('getServiceWorkerVersion', () => {
  it('pregunta al service worker activo y entrega su versión', async () => {
    const harness = installServiceWorker()
    harness.registration.active?.postMessage.mockImplementation((_message: unknown, transfer: MessagePort[]) => {
      transfer[0].postMessage({ type: 'vigilia:version', version: '1.0.0' })
    })

    await expect(getServiceWorkerVersion()).resolves.toBe('1.0.0')
    expect(harness.registration.active?.postMessage).toHaveBeenCalledWith({ type: 'vigilia:get-version' }, [expect.anything()])
  })

  it('sin service worker activo o sin respuesta devuelve null', async () => {
    const harness = installServiceWorker()
    harness.registration.active = null
    await expect(getServiceWorkerVersion()).resolves.toBeNull()
  })
})

describe('closeSystemNotifications', () => {
  function withShown(shown: Array<{ data: unknown; close: ReturnType<typeof vi.fn> }>) {
    const harness = installServiceWorker()
    Object.assign(harness.registration, { getNotifications: vi.fn(async () => shown) })
    return harness
  }

  it('cierra solo los avisos que cumplen la condición y dice cuántos', async () => {
    const call = { data: { notificationId: 'n-1', eventKey: 'intercom.call', expiresAt: '2026-12-09T15:00:00.000Z' }, close: vi.fn() }
    const other = { data: { notificationId: 'n-2', eventKey: 'vehicle.pending', expiresAt: null }, close: vi.fn() }
    const broken = { data: null, close: vi.fn() }
    withShown([call, other, broken])

    const closed = await closeSystemNotifications((data) => data.notificationId === 'n-1')

    expect(closed).toBe(1)
    expect(call.close).toHaveBeenCalled()
    expect(other.close).not.toHaveBeenCalled()
    expect(broken.close).not.toHaveBeenCalled()
  })

  it('lee los datos del aviso con tolerancia (lo que no es texto queda en null)', async () => {
    const shown = { data: { notificationId: 7, eventKey: '', expiresAt: 'x' }, close: vi.fn() }
    withShown([shown])
    const seen: unknown[] = []

    await closeSystemNotifications((data) => {
      seen.push(data)
      return false
    })

    expect(seen).toEqual([{ notificationId: null, eventKey: null, expiresAt: 'x' }])
  })

  it('sin service worker, sin getNotifications o si falla: no hace nada y no lanza', async () => {
    await expect(closeSystemNotifications(() => true)).resolves.toBe(0)

    installServiceWorker()
    await expect(closeSystemNotifications(() => true)).resolves.toBe(0)

    const harness = installServiceWorker()
    Object.assign(harness.registration, { getNotifications: vi.fn(async () => Promise.reject(new Error('sin permiso'))) })
    await expect(closeSystemNotifications(() => true)).resolves.toBe(0)
  })
})
