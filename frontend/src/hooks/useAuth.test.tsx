import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { ApiError } from '@/helpers/httpErrors'
import { useAuth } from './useAuth'

const authApiMock = vi.hoisted(() => ({
  getUser: vi.fn(),
  signOutUser: vi.fn(),
}))
vi.mock('@/api/AuthAPI', () => authApiMock)

const webSocketServiceMock = vi.hoisted(() => ({ disconnect: vi.fn() }))
vi.mock('@/services/WebSocketService', () => ({ webSocketService: webSocketServiceMock }))

const pushSessionMock = vi.hoisted(() => ({ releaseThisDevice: vi.fn() }))
vi.mock('@/services/pushDeviceSession', () => pushSessionMock)

beforeEach(() => {
  vi.clearAllMocks()
  authApiMock.getUser.mockResolvedValue({ id: 'user-1', name: 'Ana' })
  authApiMock.signOutUser.mockResolvedValue(undefined)
  pushSessionMock.releaseThisDevice.mockResolvedValue(undefined)
})

describe('useAuth: logout y los avisos con Vigilia cerrada', () => {
  function setup() {
    const queryClient = createTestQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    return renderHook(() => useAuth(), { wrapper })
  }

  it('da de baja este equipo ANTES de cerrar la sesión (la baja necesita la sesión vigente)', async () => {
    const { result } = setup()

    await act(async () => {
      await result.current.logout()
    })

    expect(pushSessionMock.releaseThisDevice).toHaveBeenCalledTimes(1)
    expect(pushSessionMock.releaseThisDevice.mock.invocationCallOrder[0]).toBeLessThan(
      authApiMock.signOutUser.mock.invocationCallOrder[0],
    )
  })

  it('si la baja del equipo falla, el cierre de sesión sigue igual', async () => {
    pushSessionMock.releaseThisDevice.mockRejectedValue(new Error('sin red'))
    const { result } = setup()

    await act(async () => {
      await result.current.logout()
    })

    expect(authApiMock.signOutUser).toHaveBeenCalledTimes(1)
  })
})

describe('useAuth: logout', () => {
  it('cierra el socket de la sesión antes de cerrar la sesión en el servidor', async () => {
    const queryClient = createTestQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useAuth(), { wrapper })

    await act(async () => {
      await result.current.logout()
    })

    expect(webSocketServiceMock.disconnect).toHaveBeenCalledTimes(1)
    expect(authApiMock.signOutUser).toHaveBeenCalledTimes(1)
    expect(webSocketServiceMock.disconnect.mock.invocationCallOrder[0]).toBeLessThan(
      authApiMock.signOutUser.mock.invocationCallOrder[0],
    )
  })
})

describe('useAuth: caché al cerrar sesión', () => {
  it('limpia TODA la caché (pases, códigos, solicitudes), no solo el usuario', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.data).toBeDefined())
    queryClient.setQueryData(['visits'], [{ id: 'v1', qrCode: 'secreto' }])
    queryClient.setQueryData(['visit-qr', 'v1'], 'codigo')

    await act(async () => {
      await result.current.logout()
    })

    expect(queryClient.getQueryData(['visits'])).toBeUndefined()
    expect(queryClient.getQueryData(['visit-qr', 'v1'])).toBeUndefined()
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
  })
})

describe('useAuth: reintentos de la sesión', () => {
  function wrapperFor(queryClient: ReturnType<typeof createTestQueryClient>) {
    return ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }

  it('un 401 (visitante sin sesión) no se reintenta: falla de inmediato', async () => {
    authApiMock.getUser.mockRejectedValue(new ApiError('Unauthorized', 401))
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperFor(createTestQueryClient()) })

    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 500 })
    expect(authApiMock.getUser).toHaveBeenCalledTimes(1)
  })

  it('un fallo transitorio sí se reintenta una vez', async () => {
    authApiMock.getUser.mockRejectedValueOnce(new Error('red caída')).mockResolvedValueOnce({ id: 'user-1', name: 'Ana' })
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperFor(createTestQueryClient()) })

    await waitFor(() => expect(result.current.data).toEqual({ id: 'user-1', name: 'Ana' }), { timeout: 3_000 })
    expect(authApiMock.getUser).toHaveBeenCalledTimes(2)
  })
})
