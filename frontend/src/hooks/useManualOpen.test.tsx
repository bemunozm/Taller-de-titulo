import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ManualOpenResult, ManualOpenType } from '@/api/AccessAPI'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { useManualOpen } from './useManualOpen'

const accessApi = vi.hoisted(() => ({
  manualOpen: vi.fn<(type: ManualOpenType, organizationId?: string) => Promise<ManualOpenResult>>(),
}))
vi.mock('@/api/AccessAPI', () => accessApi)
vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: vi.fn().mockResolvedValue([]) }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ isSuperAdmin: false, hasPermission: () => true }),
}))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))

let queryClient = createTestQueryClient()

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  queryClient = createTestQueryClient()
})

describe('useManualOpen: doble disparo', () => {
  it('dos open() en el mismo tick envían una sola petición', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const { result } = renderHook(() => useManualOpen(), { wrapper })

    act(() => {
      result.current.open('vehicular')
      result.current.open('vehicular')
    })

    await waitFor(() => expect(result.current.cooldown).toBe(true))
    expect(accessApi.manualOpen).toHaveBeenCalledTimes(1)
  })

  it('tras un error la guarda se libera y se puede volver a abrir', async () => {
    accessApi.manualOpen.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ delivered: true, modules: 1 })
    const { result } = renderHook(() => useManualOpen(), { wrapper })

    act(() => result.current.open('pedestrian'))
    await waitFor(() => expect(result.current.pendingType).toBeNull())
    expect(accessApi.manualOpen).toHaveBeenCalledTimes(1)

    act(() => result.current.open('pedestrian'))
    await waitFor(() => expect(accessApi.manualOpen).toHaveBeenCalledTimes(2))
  })
})
