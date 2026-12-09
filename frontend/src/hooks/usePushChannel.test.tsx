import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { PlatformEnv } from '@/helpers/pushPlatform'
import { deriveStatus, usePushChannel } from './usePushChannel'

const api = vi.hoisted(() => ({
  getPushConfig: vi.fn(),
  listPushDevices: vi.fn(),
  identifyCurrentPushDevice: vi.fn(),
  registerPushDevice: vi.fn(),
  releasePushDevice: vi.fn(),
  removePushDevice: vi.fn(),
  isPushTransferConflict: vi.fn(() => false),
}))
vi.mock('@/api/PushAPI', () => api)

const client = vi.hoisted(() => ({
  getBrowserPermission: vi.fn(),
  getCurrentSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
}))
vi.mock('@/services/pushClient', () => client)

const platform = vi.hoisted(() => ({ readPlatformEnv: vi.fn() }))
vi.mock('@/helpers/pushPlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/pushPlatform')>()),
  readPlatformEnv: platform.readPlatformEnv,
}))

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1' } }) }))

const DESKTOP_ENV: PlatformEnv = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126',
  platform: 'Win32',
  maxTouchPoints: 0,
  standalone: false,
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  isSecureContext: true,
}
const IPHONE_ENV: PlatformEnv = {
  ...DESKTOP_ENV,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1',
  platform: 'iPhone',
  maxTouchPoints: 5,
}

const SUBSCRIPTION = { endpoint: 'https://push.test/abc', toJSON: () => ({ endpoint: 'https://push.test/abc', keys: { p256dh: 'k', auth: 'a' } }) }
const THIS_DEVICE = { id: 'dev-1', label: 'Chrome en Windows', createdAt: null, lastSeenAt: null, lastSuccessAt: null, current: true }

let requestPermission: ReturnType<typeof vi.fn>
let permission: NotificationPermission

function wrapperFor() {
  const queryClient = createTestQueryClient()
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  permission = 'default'
  requestPermission = vi.fn(async () => 'granted' as NotificationPermission)
  vi.stubGlobal('Notification', {
    get permission() {
      return permission
    },
    requestPermission,
  })
  platform.readPlatformEnv.mockReturnValue(DESKTOP_ENV)
  client.getBrowserPermission.mockImplementation(() => permission)
  client.getCurrentSubscription.mockResolvedValue(null)
  api.getPushConfig.mockResolvedValue({ enabled: true, publicKey: 'clave-publica' })
  api.listPushDevices.mockResolvedValue([])
  api.identifyCurrentPushDevice.mockResolvedValue(null)
})

describe('usePushChannel: estado', () => {
  it('canal apagado en el servidor: "disabled", sin consultar equipos ni mostrar errores', async () => {
    api.getPushConfig.mockResolvedValue({ enabled: false, publicKey: null })

    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('disabled'))
    expect(api.listPushDevices).not.toHaveBeenCalled()
    expect(result.current.devices).toEqual([])
  })

  it('no se pudo consultar al servidor: "unavailable", y se puede reintentar', async () => {
    api.getPushConfig.mockRejectedValue(new Error('sin red'))
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    // La consulta reintenta una vez (con espera) antes de rendirse.
    await waitFor(() => expect(result.current.status).toBe('unavailable'), { timeout: 4000 })
    api.getPushConfig.mockResolvedValue({ enabled: true, publicKey: 'clave-publica' })
    act(() => result.current.retryConfig())

    await waitFor(() => expect(result.current.status).toBe('ready'))
  })

  it('iPhone sin instalar: "ios-install" (aunque el servidor tenga el canal)', async () => {
    platform.readPlatformEnv.mockReturnValue(IPHONE_ENV)

    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('ios-install'))
    expect(result.current.platform).toBe('ios')
  })

  it('navegador sin soporte: "unsupported" con el motivo', async () => {
    platform.readPlatformEnv.mockReturnValue({ ...DESKTOP_ENV, hasPushManager: false })

    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('unsupported'))
    expect(result.current.support).toMatchObject({ status: 'unsupported', reason: 'no-browser-support' })
  })

  it('permiso bloqueado en el navegador: "blocked"', async () => {
    permission = 'denied'

    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('blocked'))
  })

  it('permiso concedido, suscripción local y equipo registrado: "active"', async () => {
    permission = 'granted'
    client.getCurrentSubscription.mockResolvedValue(SUBSCRIPTION)
    const serverDevice = { id: THIS_DEVICE.id, label: THIS_DEVICE.label, createdAt: null, lastSeenAt: null, lastSuccessAt: null }
    api.listPushDevices.mockResolvedValue([serverDevice, { ...serverDevice, id: 'dev-2' }])
    api.identifyCurrentPushDevice.mockResolvedValue(THIS_DEVICE)

    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('active'))
    // El endpoint viaja en el cuerpo de /current, no en la lista.
    expect(api.listPushDevices).toHaveBeenCalledWith()
    expect(api.identifyCurrentPushDevice).toHaveBeenCalledWith('https://push.test/abc')
    expect(result.current.thisDevice?.id).toBe('dev-1')
    expect(result.current.devices.map((device) => [device.id, device.current])).toEqual([
      ['dev-1', true],
      ['dev-2', false],
    ])
  })

  it('suscripción local que el servidor no conoce: "ready" (activar la registra, sin volver a pedir permiso)', async () => {
    permission = 'granted'
    client.getCurrentSubscription.mockResolvedValue(SUBSCRIPTION)
    api.listPushDevices.mockResolvedValue([])

    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('ready'))
  })

  it('sin permiso todavía: "ready"', async () => {
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })

    await waitFor(() => expect(result.current.status).toBe('ready'))
  })
})

describe('deriveStatus', () => {
  const base = {
    userId: 'u',
    configStatus: 'success' as const,
    enabled: true,
    support: { status: 'supported', platform: 'desktop', standalone: false } as const,
    localStatus: 'success' as const,
    permission: 'default' as const,
    endpoint: null,
    devicesStatus: 'success' as const,
    hasThisDevice: false,
  }

  it('sin sesión o mientras llega la configuración: "loading"', () => {
    expect(deriveStatus({ ...base, userId: undefined })).toBe('loading')
    expect(deriveStatus({ ...base, configStatus: 'pending' })).toBe('loading')
    expect(deriveStatus({ ...base, localStatus: 'pending' })).toBe('loading')
  })

  it('con suscripción local concedida, mientras llega la lista de equipos: "loading" (no parpadea "ready")', () => {
    expect(deriveStatus({ ...base, permission: 'granted', endpoint: 'https://x', devicesStatus: 'pending' })).toBe('loading')
  })

  it('si la lista de equipos falló, no se afirma que está activo', () => {
    expect(deriveStatus({ ...base, permission: 'granted', endpoint: 'https://x', devicesStatus: 'error' })).toBe('ready')
  })
})

describe('usePushChannel: activar', () => {
  it('pide el permiso en el mismo instante del gesto (antes de cualquier espera), suscribe y registra el equipo', async () => {
    client.subscribeToPush.mockResolvedValue(SUBSCRIPTION)
    api.registerPushDevice.mockResolvedValue(THIS_DEVICE)
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    act(() => {
      void result.current.activate()
    })
    // Síncrono: el permiso se pidió dentro del gesto, sin esperar a nada.
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(client.subscribeToPush).not.toHaveBeenCalled()

    await waitFor(() => expect(result.current.activation.phase).toBe('done'))
    expect(client.subscribeToPush).toHaveBeenCalledWith('clave-publica')
    expect(api.registerPushDevice).toHaveBeenCalledWith(SUBSCRIPTION.toJSON())
    expect(result.current.activation.device).toEqual(THIS_DEVICE)
  })

  it('un segundo toque mientras se activa no repite el permiso', async () => {
    let finish: (value: NotificationPermission) => void = () => undefined
    requestPermission.mockReturnValue(new Promise<NotificationPermission>((resolve) => (finish = resolve)))
    client.subscribeToPush.mockResolvedValue(SUBSCRIPTION)
    api.registerPushDevice.mockResolvedValue(THIS_DEVICE)
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    act(() => {
      void result.current.activate()
      void result.current.activate()
    })
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(result.current.activation.phase).toBe('working')

    finish('granted')
    await waitFor(() => expect(result.current.activation.phase).toBe('done'))
  })

  it('si la persona deniega el permiso, el canal queda "blocked" y no se suscribe nada', async () => {
    requestPermission.mockImplementation(async () => {
      permission = 'denied'
      return 'denied' as NotificationPermission
    })
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    await act(async () => {
      await result.current.activate()
    })

    await waitFor(() => expect(result.current.status).toBe('blocked'))
    expect(client.subscribeToPush).not.toHaveBeenCalled()
    expect(result.current.activation.phase).toBe('idle')
  })

  it('si cierra el diálogo sin elegir, se le dice y puede volver a intentarlo', async () => {
    requestPermission.mockResolvedValue('default')
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    await act(async () => {
      await result.current.activate()
    })

    expect(result.current.activation).toMatchObject({ phase: 'dismissed', message: expect.stringMatching(/no diste el permiso/i) })
    expect(client.subscribeToPush).not.toHaveBeenCalled()
    expect(result.current.status).toBe('ready')
  })

  it('si falla el registro en el servidor muestra el error y el reintento funciona sin volver a pedir permiso al sistema', async () => {
    client.subscribeToPush.mockResolvedValue(SUBSCRIPTION)
    api.registerPushDevice.mockRejectedValueOnce(new Error('No pudimos activar los avisos en este equipo.'))
    api.registerPushDevice.mockResolvedValue(THIS_DEVICE)
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    await act(async () => {
      await result.current.activate()
    })
    expect(result.current.activation).toMatchObject({ phase: 'error', message: 'No pudimos activar los avisos en este equipo.' })

    await act(async () => {
      await result.current.activate()
    })
    expect(result.current.activation.phase).toBe('done')
  })

  it('un fallo del navegador al suscribir se informa como error', async () => {
    client.subscribeToPush.mockRejectedValue(new Error('Los avisos tardaron demasiado en prepararse.'))
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    await act(async () => {
      await result.current.activate()
    })

    expect(result.current.activation).toMatchObject({ phase: 'error', message: 'Los avisos tardaron demasiado en prepararse.' })
    expect(api.registerPushDevice).not.toHaveBeenCalled()
  })

  it('tras activar, el estado pasa a "active" cuando el servidor ya lista este equipo', async () => {
    client.subscribeToPush.mockImplementation(async () => {
      permission = 'granted'
      client.getCurrentSubscription.mockResolvedValue(SUBSCRIPTION)
      api.listPushDevices.mockResolvedValue([{ id: THIS_DEVICE.id, label: THIS_DEVICE.label, createdAt: null, lastSeenAt: null, lastSuccessAt: null }])
      api.identifyCurrentPushDevice.mockResolvedValue(THIS_DEVICE)
      return SUBSCRIPTION
    })
    api.registerPushDevice.mockResolvedValue(THIS_DEVICE)
    const { result } = renderHook(() => usePushChannel(), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.status).toBe('ready'))

    await act(async () => {
      await result.current.activate()
    })

    await waitFor(() => expect(result.current.status).toBe('active'))
  })
})
