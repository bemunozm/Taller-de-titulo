import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import {
  loadPushDevices,
  registerThisDevice,
  RELEASE_TIMEOUT_MS,
  releaseDeviceAfterSessionEnded,
  releaseThisDevice,
  syncThisDevice,
} from './pushDeviceSession'

const TRANSFER_MESSAGE = 'No se pudieron activar los avisos en este equipo. Desactívalos desde el navegador y vuelve a activarlos.'

const api = vi.hoisted(() => ({
  getPushConfig: vi.fn(),
  listPushDevices: vi.fn(),
  identifyCurrentPushDevice: vi.fn(),
  registerPushDevice: vi.fn(),
  releasePushDevice: vi.fn(),
  removePushDevice: vi.fn(),
  isPushTransferConflict: vi.fn(),
}))
vi.mock('@/api/PushAPI', () => api)

const client = vi.hoisted(() => ({
  getBrowserPermission: vi.fn(),
  getCurrentSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
}))
vi.mock('@/services/pushClient', () => client)

const keys = vi.hoisted(() => ({
  sameApplicationServerKey: vi.fn(),
  urlBase64ToUint8Array: vi.fn(() => new Uint8Array([4])),
}))
vi.mock('@/helpers/pushKey', () => keys)

const SUBSCRIPTION_JSON = { endpoint: 'https://push.test/abc', keys: { p256dh: 'k', auth: 'a' } }

function makeSubscription(json: unknown = SUBSCRIPTION_JSON) {
  return {
    endpoint: 'https://push.test/abc',
    options: { applicationServerKey: new Uint8Array([4]).buffer },
    toJSON: () => json,
    unsubscribe: vi.fn(async () => true),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  client.getBrowserPermission.mockReturnValue('granted')
  api.getPushConfig.mockResolvedValue({ enabled: true, publicKey: 'clave' })
  api.isPushTransferConflict.mockImplementation((error: unknown) => error instanceof ApiError && error.message === TRANSFER_MESSAGE)
  keys.sameApplicationServerKey.mockReturnValue(true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('loadPushDevices', () => {
  it('marca como actual el equipo que el servidor identifica por el endpoint (en el cuerpo)', async () => {
    api.listPushDevices.mockResolvedValue([{ id: 'otro' }, { id: 'este' }])
    api.identifyCurrentPushDevice.mockResolvedValue({ id: 'este', current: true })

    const devices = await loadPushDevices('https://push.test/abc')

    expect(api.identifyCurrentPushDevice).toHaveBeenCalledWith('https://push.test/abc')
    expect(devices).toEqual([
      { id: 'otro', current: false },
      { id: 'este', current: true },
    ])
  })

  it('sin suscripción local no pregunta cuál es este equipo; si /current falla, la lista igual se muestra', async () => {
    api.listPushDevices.mockResolvedValue([{ id: 'a' }])
    await expect(loadPushDevices(null)).resolves.toEqual([{ id: 'a', current: false }])
    expect(api.identifyCurrentPushDevice).not.toHaveBeenCalled()

    api.identifyCurrentPushDevice.mockRejectedValue(new Error('sin red'))
    await expect(loadPushDevices('https://push.test/abc')).resolves.toEqual([{ id: 'a', current: false }])
  })
})

describe('registerThisDevice', () => {
  it('registra la suscripción tal cual cuando el servidor la acepta', async () => {
    const subscription = makeSubscription()
    api.registerPushDevice.mockResolvedValue({ id: 'dev-1' })

    await expect(registerThisDevice(subscription as unknown as PushSubscription, 'clave')).resolves.toEqual({ id: 'dev-1' })
    expect(subscription.unsubscribe).not.toHaveBeenCalled()
  })

  it('409 de traspaso: cancela la suscripción local, crea una nueva y reintenta UNA vez', async () => {
    const old = makeSubscription()
    const fresh = makeSubscription({ endpoint: 'https://push.test/nuevo', keys: { p256dh: 'k2', auth: 'a2' } })
    api.registerPushDevice.mockRejectedValueOnce(new ApiError(TRANSFER_MESSAGE, 409))
    api.registerPushDevice.mockResolvedValueOnce({ id: 'dev-2' })
    client.subscribeToPush.mockResolvedValue(fresh)

    await expect(registerThisDevice(old as unknown as PushSubscription, 'clave')).resolves.toEqual({ id: 'dev-2' })

    expect(old.unsubscribe).toHaveBeenCalledTimes(1)
    expect(client.subscribeToPush).toHaveBeenCalledWith('clave')
    expect(api.registerPushDevice).toHaveBeenCalledTimes(2)
    expect(api.registerPushDevice).toHaveBeenLastCalledWith(fresh.toJSON())
  })

  it('si el 409 de traspaso persiste, un error claro en español (sin jerga) y sin tercer intento', async () => {
    const old = makeSubscription()
    api.registerPushDevice.mockRejectedValue(new ApiError(TRANSFER_MESSAGE, 409))
    client.subscribeToPush.mockResolvedValue(makeSubscription())

    const error = await registerThisDevice(old as unknown as PushSubscription, 'clave').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).message).toMatch(/no pudimos activar los avisos/i)
    expect((error as ApiError).message).not.toMatch(/push|vapid|endpoint/i)
    expect(api.registerPushDevice).toHaveBeenCalledTimes(2)
  })

  it('otros errores (por ejemplo el tope de equipos) no re-suscriben', async () => {
    const subscription = makeSubscription()
    api.registerPushDevice.mockRejectedValue(new ApiError('Ya tienes 10 equipos', 409))

    await expect(registerThisDevice(subscription as unknown as PushSubscription, 'clave')).rejects.toThrow('Ya tienes 10 equipos')

    expect(subscription.unsubscribe).not.toHaveBeenCalled()
    expect(client.subscribeToPush).not.toHaveBeenCalled()
  })
})

describe('syncThisDevice', () => {
  it('registra en el servidor la suscripción que este navegador ya tiene', async () => {
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.registerPushDevice.mockResolvedValue({ id: 'dev-1' })

    await expect(syncThisDevice()).resolves.toEqual({ id: 'dev-1' })
    expect(api.registerPushDevice).toHaveBeenCalledWith(SUBSCRIPTION_JSON)
    expect(client.subscribeToPush).not.toHaveBeenCalled()
  })

  it('sin permiso concedido o sin suscripción no hace nada (nunca pide permiso por su cuenta)', async () => {
    client.getBrowserPermission.mockReturnValue('default')
    await expect(syncThisDevice()).resolves.toBeNull()

    client.getBrowserPermission.mockReturnValue('granted')
    client.getCurrentSubscription.mockResolvedValue(null)
    await expect(syncThisDevice()).resolves.toBeNull()

    expect(api.registerPushDevice).not.toHaveBeenCalled()
  })

  it('con el canal apagado en el servidor no registra nada', async () => {
    client.getCurrentSubscription.mockResolvedValue(makeSubscription())
    api.getPushConfig.mockResolvedValue({ enabled: false, publicKey: null })

    await expect(syncThisDevice()).resolves.toBeNull()
    expect(api.registerPushDevice).not.toHaveBeenCalled()
  })

  it('si la clave del servidor cambió, vuelve a suscribir y registra la nueva suscripción', async () => {
    const old = makeSubscription()
    const fresh = makeSubscription({ endpoint: 'https://push.test/nuevo', keys: { p256dh: 'k2', auth: 'a2' } })
    client.getCurrentSubscription.mockResolvedValue(old)
    keys.sameApplicationServerKey.mockReturnValue(false)
    client.subscribeToPush.mockResolvedValue(fresh)
    api.registerPushDevice.mockResolvedValue({ id: 'dev-9' })

    await expect(syncThisDevice()).resolves.toEqual({ id: 'dev-9' })

    expect(client.subscribeToPush).toHaveBeenCalledWith('clave')
    expect(api.registerPushDevice).toHaveBeenCalledWith(fresh.toJSON())
    expect(api.registerPushDevice).not.toHaveBeenCalledWith(SUBSCRIPTION_JSON)
  })
})

describe('releaseThisDevice (cierre de sesión)', () => {
  it('identifica este equipo por /current, lo da de baja por id y cancela la suscripción local', async () => {
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.identifyCurrentPushDevice.mockResolvedValue({ id: 'este', current: true })
    api.removePushDevice.mockResolvedValue(undefined)

    await releaseThisDevice()

    expect(api.identifyCurrentPushDevice).toHaveBeenCalledWith('https://push.test/abc')
    expect(api.removePushDevice).toHaveBeenCalledTimes(1)
    expect(api.removePushDevice).toHaveBeenCalledWith('este')
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1)
    // La baja se hace antes de cancelar la suscripción local.
    expect(api.removePushDevice.mock.invocationCallOrder[0]).toBeLessThan(subscription.unsubscribe.mock.invocationCallOrder[0])
  })

  it('sin suscripción en este navegador no llama al servidor', async () => {
    client.getCurrentSubscription.mockResolvedValue(null)

    await releaseThisDevice()

    expect(api.identifyCurrentPushDevice).not.toHaveBeenCalled()
  })

  it('si el servidor falla (sin red, sesión vencida), igual cancela la suscripción local y no lanza', async () => {
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.identifyCurrentPushDevice.mockRejectedValue(new Error('sin red'))

    await expect(releaseThisDevice()).resolves.toBeUndefined()

    expect(subscription.unsubscribe).toHaveBeenCalled()
  })

  it('si el servidor no responde, no retiene el cierre de sesión más allá del tope', async () => {
    vi.useFakeTimers()
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.identifyCurrentPushDevice.mockReturnValue(new Promise(() => undefined))

    let finished = false
    const pending = releaseThisDevice().then(() => {
      finished = true
    })

    await vi.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS - 100)
    expect(finished).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await pending

    expect(finished).toBe(true)
    expect(subscription.unsubscribe).toHaveBeenCalled()
  })

  it('un fallo al cancelar la suscripción local tampoco lanza', async () => {
    const subscription = makeSubscription()
    subscription.unsubscribe.mockRejectedValue(new Error('boom'))
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.identifyCurrentPushDevice.mockResolvedValue(null)

    await expect(releaseThisDevice()).resolves.toBeUndefined()
  })

  it('si el servidor no lo reconoce (404 = ya lo habían quitado), no intenta borrar nada', async () => {
    client.getCurrentSubscription.mockResolvedValue(makeSubscription())
    api.identifyCurrentPushDevice.mockResolvedValue(null)

    await releaseThisDevice()

    expect(api.removePushDevice).not.toHaveBeenCalled()
  })
})

describe('releaseDeviceAfterSessionEnded (sesión vencida)', () => {
  it('da de baja por prueba de posesión (sin sesión) y cancela la suscripción local', async () => {
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.releasePushDevice.mockResolvedValue(undefined)

    await releaseDeviceAfterSessionEnded()

    expect(api.releasePushDevice).toHaveBeenCalledWith(SUBSCRIPTION_JSON)
    expect(api.identifyCurrentPushDevice).not.toHaveBeenCalled()
    expect(api.removePushDevice).not.toHaveBeenCalled()
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('sin suscripción local no hace nada', async () => {
    client.getCurrentSubscription.mockResolvedValue(null)

    await releaseDeviceAfterSessionEnded()

    expect(api.releasePushDevice).not.toHaveBeenCalled()
  })

  it('si falla por red o por exceso de intentos (429), igual suelta la suscripción local y no lanza', async () => {
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.releasePushDevice.mockRejectedValue(new ApiError('demasiados', 429))

    await expect(releaseDeviceAfterSessionEnded()).resolves.toBeUndefined()

    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('no se queda esperando al servidor más allá del tope', async () => {
    vi.useFakeTimers()
    const subscription = makeSubscription()
    client.getCurrentSubscription.mockResolvedValue(subscription)
    api.releasePushDevice.mockReturnValue(new Promise(() => undefined))

    const pending = releaseDeviceAfterSessionEnded()
    await vi.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS + 100)
    await pending

    expect(subscription.unsubscribe).toHaveBeenCalled()
  })
})
