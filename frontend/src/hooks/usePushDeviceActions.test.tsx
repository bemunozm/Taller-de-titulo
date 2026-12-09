import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { PushDevice } from '@/types/notificationSettings'
import { usePushDeviceActions } from './usePushDeviceActions'

const api = vi.hoisted(() => ({ removePushDevice: vi.fn(), sendPushDeviceTest: vi.fn() }))
vi.mock('@/api/PushAPI', () => ({ ...api, PUSH_TEST_UNREGISTERED: 410 }))
const client = vi.hoisted(() => ({ unsubscribeFromPush: vi.fn() }))
vi.mock('@/services/pushClient', () => client)

const DEVICE: PushDevice = {
  id: 'dev-1',
  label: 'Chrome en Windows',
  createdAt: null,
  lastSeenAt: null,
  lastSuccessAt: null,
  current: false,
}

function wrapperFor() {
  const queryClient = createTestQueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  return { Wrapper, invalidate }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('usePushDeviceActions', () => {
  it('quitar otro equipo no toca la suscripción de este navegador', async () => {
    api.removePushDevice.mockResolvedValue(undefined)
    const { Wrapper } = wrapperFor()
    const { result } = renderHook(() => usePushDeviceActions(), { wrapper: Wrapper })
    act(() => result.current.remove(DEVICE))
    await waitFor(() => expect(api.removePushDevice).toHaveBeenCalledWith('dev-1'))
    expect(client.unsubscribeFromPush).not.toHaveBeenCalled()
  })

  it('quitar ESTE equipo también cancela la suscripción del navegador', async () => {
    api.removePushDevice.mockResolvedValue(undefined)
    const { Wrapper } = wrapperFor()
    const { result } = renderHook(() => usePushDeviceActions(), { wrapper: Wrapper })
    act(() => result.current.remove({ ...DEVICE, current: true }))
    await waitFor(() => expect(client.unsubscribeFromPush).toHaveBeenCalledTimes(1))
  })

  it('si no se puede quitar, lo dice', async () => {
    api.removePushDevice.mockRejectedValue(new ApiError('No pudimos quitar el equipo. Inténtalo de nuevo.', 500))
    const { Wrapper } = wrapperFor()
    const { result } = renderHook(() => usePushDeviceActions(), { wrapper: Wrapper })
    act(() => result.current.remove(DEVICE))
    await waitFor(() => expect(result.current.removeError).toBe('No pudimos quitar el equipo. Inténtalo de nuevo.'))
  })

  it('el aviso de prueba se envía y confirma', async () => {
    api.sendPushDeviceTest.mockResolvedValue(undefined)
    const { Wrapper } = wrapperFor()
    const { result } = renderHook(() => usePushDeviceActions(), { wrapper: Wrapper })
    act(() => result.current.sendTest(DEVICE))
    await waitFor(() => expect(result.current.testFeedback?.status).toBe('sent'))
    expect(result.current.testFeedback?.message).toContain('debería llegar')
  })

  it('410: dice que el equipo ya no recibe avisos y recarga la lista', async () => {
    api.sendPushDeviceTest.mockRejectedValue(new ApiError('Este equipo ya no recibe avisos. Actívalos de nuevo para volver a recibirlos.', 410))
    const { Wrapper, invalidate } = wrapperFor()
    const { result } = renderHook(() => usePushDeviceActions(), { wrapper: Wrapper })
    act(() => result.current.sendTest(DEVICE))
    await waitFor(() => expect(result.current.testFeedback?.status).toBe('error'))
    expect(result.current.testFeedback?.message).toContain('ya no recibe avisos')
    expect(invalidate).toHaveBeenCalled()
  })
})
