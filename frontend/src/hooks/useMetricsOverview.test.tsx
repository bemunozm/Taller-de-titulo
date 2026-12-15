import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { overviewFixture } from '@/test/metricsFixtures'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { useMetricsOverview } from './useMetricsOverview'

const api = vi.hoisted(() => ({ getMetricsOverview: vi.fn() }))
vi.mock('@/api/DashboardAPI', () => ({ default: api }))

/** Un cliente propio por prueba, estable entre renders (un `rerender` no debe vaciar la caché). */
function wrapperFor() {
  const client = createTestQueryClient()
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

const NOW = new Date('2026-12-08T18:30:00Z')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useMetricsOverview', () => {
  it('pide el período con la medianoche de Chile y entrega las secciones', async () => {
    api.getMetricsOverview.mockResolvedValue(overviewFixture())
    const { result } = renderHook(() => useMetricsOverview({ preset: 'today', from: '', to: '' }), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.data?.generatedAt).toBe('2026-12-08T18:32:10.000Z'))
    // Hoy en Chile arranca a las 00:00 (UTC-3 en diciembre) y llega hasta ahora.
    expect(api.getMetricsOverview).toHaveBeenCalledWith('2026-12-08T03:00:00.000Z', '2026-12-08T18:30:00.000Z')
  })

  it('un período personalizado inválido no consulta', () => {
    renderHook(() => useMetricsOverview({ preset: 'custom', from: '2026-12-05', to: '2026-12-01' }), { wrapper: wrapperFor() })
    expect(api.getMetricsOverview).not.toHaveBeenCalled()
  })

  it('un error del servidor no se reintenta en silencio: llega a la vista', async () => {
    api.getMetricsOverview.mockRejectedValue(new Error('Las métricas llegaron con un formato inesperado.'))
    const { result } = renderHook(() => useMetricsOverview({ preset: '7d', from: '', to: '' }), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error?.message).toBe('Las métricas llegaron con un formato inesperado.')
  })

  it('al cambiar de período conserva lo anterior mientras llega lo nuevo', async () => {
    api.getMetricsOverview.mockResolvedValueOnce(overviewFixture())
    const { result, rerender } = renderHook(({ preset }) => useMetricsOverview({ preset, from: '', to: '' }), {
      wrapper: wrapperFor(),
      initialProps: { preset: '7d' as 'today' | '7d' | '30d' },
    })
    await waitFor(() => expect(result.current.data).toBeDefined())
    api.getMetricsOverview.mockReturnValue(new Promise(() => undefined))
    rerender({ preset: '30d' })
    expect(result.current.data).toBeDefined()
    expect(result.current.isPlaceholderData).toBe(true)
  })
})
