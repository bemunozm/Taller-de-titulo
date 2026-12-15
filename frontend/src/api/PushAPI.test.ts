import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import {
  getPushConfig,
  identifyCurrentPushDevice,
  isPushTransferConflict,
  listPushDevices,
  PUSH_TRANSFER_CONFLICT_MESSAGE,
  releasePushDevice,
  registerPushDevice,
  removePushDevice,
  sendPushDeviceTest,
} from './PushAPI'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

function axiosError(status: number, data: unknown = {}): AxiosError {
  const response = { status, data, statusText: '', headers: {}, config: {} } as AxiosResponse
  return new AxiosError('fallo', undefined, undefined, undefined, response)
}

const SUBSCRIPTION = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  expirationTime: null,
  keys: { p256dh: 'clave-publica', auth: 'secreto' },
}

const DEVICE = {
  id: 'dev-1',
  label: 'Chrome en Android',
  createdAt: '2026-12-01T10:00:00.000Z',
  lastSeenAt: '2026-12-09T10:00:00.000Z',
  lastSuccessAt: null,
  current: true,
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getPushConfig', () => {
  it('canal encendido: entrega la clave pública', async () => {
    http.get.mockResolvedValue({ data: { enabled: true, publicKey: 'B-clave' } })

    await expect(getPushConfig()).resolves.toEqual({ enabled: true, publicKey: 'B-clave' })
    expect(http.get).toHaveBeenCalledWith('/notifications/push/config')
  })

  it('sin claves en el servidor es { enabled: false }, no un error', async () => {
    http.get.mockResolvedValue({ data: { enabled: false, publicKey: null } })

    await expect(getPushConfig()).resolves.toEqual({ enabled: false, publicKey: null })
  })

  it('encendido pero sin clave pública se trata como apagado (no hay con qué suscribir)', async () => {
    http.get.mockResolvedValue({ data: { enabled: true, publicKey: null } })

    await expect(getPushConfig()).resolves.toEqual({ enabled: false, publicKey: null })
  })

  it('un error de red se propaga (quien consulta decide qué mostrar)', async () => {
    http.get.mockRejectedValue(axiosError(500))

    await expect(getPushConfig()).rejects.toBeDefined()
  })
})

describe('registerPushDevice', () => {
  it('manda SOLO endpoint, expirationTime y claves, aunque toJSON traiga más', async () => {
    http.post.mockResolvedValue({ data: DEVICE })

    const device = await registerPushDevice({ ...SUBSCRIPTION, extra: 'no-va', keys: { ...SUBSCRIPTION.keys, otra: 'no-va' } })

    expect(http.post).toHaveBeenCalledWith('/notifications/push/devices', {
      endpoint: SUBSCRIPTION.endpoint,
      expirationTime: null,
      keys: { p256dh: 'clave-publica', auth: 'secreto' },
    })
    expect(device).toMatchObject({ id: 'dev-1', current: true })
  })

  it.each([[null], [{}], [{ endpoint: 'https://x.test' }], [{ endpoint: '', keys: { p256dh: 'a', auth: 'b' } }], [{ endpoint: 'https://x.test', keys: { p256dh: 'a' } }]])(
    'una suscripción incompleta (%j) no llega al servidor',
    async (subscription) => {
      await expect(registerPushDevice(subscription)).rejects.toBeInstanceOf(ApiError)
      expect(http.post).not.toHaveBeenCalled()
    },
  )

  it('muestra el mensaje claro del servidor (por ejemplo, el tope de equipos)', async () => {
    http.post.mockRejectedValue(axiosError(409, { message: 'Ya tienes 10 equipos con avisos activados. Quita uno.' }))

    await expect(registerPushDevice(SUBSCRIPTION)).rejects.toMatchObject({
      status: 409,
      message: 'Ya tienes 10 equipos con avisos activados. Quita uno.',
    })
  })

  it('sin mensaje del servidor usa uno propio en español, sin jerga', async () => {
    http.post.mockRejectedValue(axiosError(409))

    const error = await registerPushDevice(SUBSCRIPTION).catch((e: unknown) => e)

    expect((error as ApiError).message).toMatch(/quita un equipo/i)
    expect((error as ApiError).message).not.toMatch(/push|vapid|suscripci/i)
  })
})

describe('listPushDevices', () => {
  it('pide los equipos sin mandar el endpoint en la URL', async () => {
    http.get.mockResolvedValue({ data: [DEVICE] })

    const serverDevice = { id: DEVICE.id, label: DEVICE.label, createdAt: DEVICE.createdAt, lastSeenAt: DEVICE.lastSeenAt, lastSuccessAt: DEVICE.lastSuccessAt }
    await expect(listPushDevices()).resolves.toEqual([serverDevice])
    expect(http.get).toHaveBeenCalledWith('/notifications/push/devices')
  })

  it('es tolerante: descarta un equipo mal formado y rellena lo que falta; ignora un current que llegue', async () => {
    http.get.mockResolvedValue({
      data: [{ id: 'ok', current: true, lastSeenAt: 'no-es-fecha' }, { label: 'sin id' }, null, 5],
    })

    await expect(listPushDevices()).resolves.toEqual([
      { id: 'ok', label: 'Equipo', createdAt: null, lastSeenAt: null, lastSuccessAt: null },
    ])
  })
})

describe('identifyCurrentPushDevice', () => {
  it('manda el endpoint en el CUERPO y marca el equipo como actual', async () => {
    http.post.mockResolvedValue({ data: { ...DEVICE, current: undefined } })

    const device = await identifyCurrentPushDevice(SUBSCRIPTION.endpoint)

    expect(http.post).toHaveBeenCalledWith('/notifications/push/devices/current', { endpoint: SUBSCRIPTION.endpoint })
    expect(device).toMatchObject({ id: 'dev-1', current: true })
  })

  it('un 404 (no está registrado a nombre de la persona) es null, no un error', async () => {
    http.post.mockRejectedValue(axiosError(404))

    await expect(identifyCurrentPushDevice(SUBSCRIPTION.endpoint)).resolves.toBeNull()
  })

  it('otro error se informa', async () => {
    http.post.mockRejectedValue(axiosError(500))

    await expect(identifyCurrentPushDevice(SUBSCRIPTION.endpoint)).rejects.toMatchObject({ status: 500 })
  })
})

describe('releasePushDevice (sesión vencida)', () => {
  it('manda solo endpoint, vencimiento y claves a la baja sin sesión', async () => {
    http.post.mockResolvedValue({ status: 204 })

    await releasePushDevice({ ...SUBSCRIPTION, extra: 'no-va' })

    expect(http.post).toHaveBeenCalledWith('/notifications/push/devices/release', {
      endpoint: SUBSCRIPTION.endpoint,
      expirationTime: null,
      keys: { p256dh: 'clave-publica', auth: 'secreto' },
    })
  })

  it('una suscripción incompleta no llega al servidor', async () => {
    await releasePushDevice({ endpoint: 'https://x.test' })

    expect(http.post).not.toHaveBeenCalled()
  })
})

describe('isPushTransferConflict', () => {
  it('reconoce el 409 de traspaso por su mensaje fijo, no el del tope de equipos', async () => {
    http.post.mockRejectedValueOnce(axiosError(409, { message: PUSH_TRANSFER_CONFLICT_MESSAGE }))
    http.post.mockRejectedValueOnce(axiosError(409, { message: 'Ya tienes 10 equipos con avisos activados. Quita uno.' }))

    const transfer = await registerPushDevice(SUBSCRIPTION).catch((e: unknown) => e)
    const limit = await registerPushDevice(SUBSCRIPTION).catch((e: unknown) => e)

    expect(isPushTransferConflict(transfer)).toBe(true)
    expect(isPushTransferConflict(limit)).toBe(false)
    expect(isPushTransferConflict(new Error(PUSH_TRANSFER_CONFLICT_MESSAGE))).toBe(false)
  })
})

describe('removePushDevice', () => {
  it('quita el equipo por su id', async () => {
    http.delete.mockResolvedValue({ status: 204 })

    await removePushDevice('dev 1/ñ')

    expect(http.delete).toHaveBeenCalledWith('/notifications/push/devices/dev%201%2F%C3%B1')
  })

  it('un 404 (ya no estaba) cuenta como éxito, p. ej. al cerrar sesión', async () => {
    http.delete.mockRejectedValue(axiosError(404))

    await expect(removePushDevice('dev-1')).resolves.toBeUndefined()
  })

  it('otro error sí se informa', async () => {
    http.delete.mockRejectedValue(axiosError(500))

    await expect(removePushDevice('dev-1')).rejects.toMatchObject({ status: 500 })
  })
})

describe('sendPushDeviceTest', () => {
  it('envía el aviso de prueba al equipo', async () => {
    http.post.mockResolvedValue({ data: { sent: true } })

    await sendPushDeviceTest('dev-1')

    expect(http.post).toHaveBeenCalledWith('/notifications/push/devices/dev-1/test')
  })

  it.each([
    [410, /ya no recibe avisos/i],
    [409, /no están disponibles/i],
    [502, /no respondió/i],
    [404, /ya no está en tu lista/i],
  ])('explica con palabras el error %i', async (status, pattern) => {
    http.post.mockRejectedValue(axiosError(status))

    const error = await sendPushDeviceTest('dev-1').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(status)
    expect((error as ApiError).message).toMatch(pattern)
  })

  it('el límite de pruebas seguidas (429) usa el mensaje común de demasiados intentos', async () => {
    http.post.mockRejectedValue(axiosError(429))

    await expect(sendPushDeviceTest('dev-1')).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/espera/i) })
  })
})
