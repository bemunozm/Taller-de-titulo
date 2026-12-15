import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { HOME_INVALIDATE_MS } from './useHomeSummary'
import { useAdminHome } from './useAdminHome'
import { useResidentHome } from './useResidentHome'

const apiMock = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1' } }) }))

const socket = vi.hoisted(() => {
  type Handler = () => void
  const handlers = { notification: new Set<Handler>(), highlight: new Set<Handler>(), updated: new Set<Handler>() }
  const subscribe = (set: Set<Handler>) => (handler: Handler) => {
    set.add(handler)
    return () => set.delete(handler)
  }
  return {
    handlers,
    service: {
      onNotification: subscribe(handlers.notification),
      onAnomalyHighlight: subscribe(handlers.highlight),
      onAnomalyUpdated: subscribe(handlers.updated),
    },
  }
})
vi.mock('@/services/WebSocketService', () => ({ webSocketService: socket.service }))

const GENERATED_AT = '2026-12-09T18:00:00.000Z'

const ADMIN_BODY = {
  generatedAt: GENERATED_AT,
  attention: { ok: true, data: [] },
  today: { ok: false },
  week: { ok: false },
  system: { ok: false },
  gate: { ok: false },
  community: { ok: false },
}

function wrapper() {
  const queryClient = createTestQueryClient()
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const set of Object.values(socket.handlers)) set.clear()
})

describe('useAdminHome', () => {
  it('pide GET /home/admin y entrega el resumen validado', async () => {
    apiMock.get.mockResolvedValue({ data: ADMIN_BODY })

    const { result } = renderHook(() => useAdminHome(), { wrapper: wrapper() })

    expect(result.current.isLoading).toBe(true)
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(apiMock.get).toHaveBeenCalledWith('/home/admin')
    expect(result.current.isLoading).toBe(false)
    expect(result.current.isFailed).toBe(false)
    // Cada sección falla por separado: la que llegó bien sigue disponible.
    expect(result.current.data?.attention).toEqual({ ok: true, data: [] })
    expect(result.current.data?.today).toEqual({ ok: false })
  })

  it('una respuesta con otra forma es un fallo de la solicitud, no cifras en cero', async () => {
    apiMock.get.mockResolvedValue({ data: { algo: 'distinto' } })

    const { result } = renderHook(() => useAdminHome(), { wrapper: wrapper() })

    await waitFor(() => expect(result.current.isFailed).toBe(true), { timeout: 4000 })
    expect(result.current.data).toBeUndefined()
  })

  it('un refresco que falla conserva lo último que llegó y lo marca como guardado', async () => {
    apiMock.get.mockResolvedValueOnce({ data: ADMIN_BODY })
    const { result } = renderHook(() => useAdminHome(), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())
    const arrivedAt = result.current.updatedAt

    apiMock.get.mockRejectedValue(new Error('Network Error'))
    act(() => {
      result.current.refetch()
    })

    await waitFor(() => expect(result.current.isStale).toBe(true), { timeout: 4000 })
    expect(result.current.data?.generatedAt).toBe(GENERATED_AT)
    expect(result.current.isFailed).toBe(false)
    expect(result.current.updatedAt).toBe(arrivedAt)
  })

  describe('eventos del socket (con throttle de 2,5 s)', () => {
    /** Dispara los eventos con el reloj falso y deja correr la ventana del throttle. */
    function fireAndWait(handlers: Set<() => void>, times = 1) {
      act(() => {
        for (let i = 0; i < times; i += 1) handlers.forEach((handler) => handler())
      })
      act(() => {
        vi.advanceTimersByTime(HOME_INVALIDATE_MS)
      })
    }

    async function loaded() {
      apiMock.get.mockResolvedValue({ data: ADMIN_BODY })
      const rendered = renderHook(() => useAdminHome(), { wrapper: wrapper() })
      await waitFor(() => expect(rendered.result.current.data).toBeDefined())
      expect(apiMock.get).toHaveBeenCalledTimes(1)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      return rendered
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it('pide el resumen de nuevo al llegar un aviso o una alerta del Guardián, por el socket que ya existe', async () => {
      await loaded()
      expect(socket.handlers.notification.size).toBe(1)
      expect(socket.handlers.highlight.size).toBe(1)
      expect(socket.handlers.updated.size).toBe(1)

      for (const [index, handlers] of [socket.handlers.notification, socket.handlers.highlight, socket.handlers.updated].entries()) {
        fireAndWait(handlers)
        vi.useRealTimers()
        await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2 + index))
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      }
    })

    it('una ráfaga de 20 eventos es una sola petición', async () => {
      await loaded()

      act(() => {
        for (let i = 0; i < 20; i += 1) {
          socket.handlers.notification.forEach((handler) => handler())
          socket.handlers.highlight.forEach((handler) => handler())
        }
      })
      // Antes de la ventana no se pide nada.
      act(() => {
        vi.advanceTimersByTime(HOME_INVALIDATE_MS - 1)
      })
      expect(apiMock.get).toHaveBeenCalledTimes(1)
      act(() => {
        vi.advanceTimersByTime(1)
      })
      vi.useRealTimers()
      await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2))
      // Y no hay una segunda petición escondida de la misma ráfaga.
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(apiMock.get).toHaveBeenCalledTimes(2)
    })

    it('al desmontar se limpia el temporizador: no pide nada después', async () => {
      const { unmount } = await loaded()

      fireAndWait(socket.handlers.notification, 3)
      // La ventana ya corrió: se pidió una vez. Ahora un evento nuevo y se desmonta antes de que venza.
      vi.useRealTimers()
      await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      act(() => socket.handlers.notification.forEach((handler) => handler()))
      unmount()
      act(() => {
        vi.advanceTimersByTime(HOME_INVALIDATE_MS * 2)
      })
      vi.useRealTimers()
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(apiMock.get).toHaveBeenCalledTimes(2)
    })
  })

  it('al desmontar se da de baja de los eventos', async () => {
    apiMock.get.mockResolvedValue({ data: ADMIN_BODY })
    const { unmount, result } = renderHook(() => useAdminHome(), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    unmount()

    expect(socket.handlers.notification.size).toBe(0)
    expect(socket.handlers.highlight.size).toBe(0)
    expect(socket.handlers.updated.size).toBe(0)
  })
})

describe('useResidentHome', () => {
  it('pide GET /home/resident y solo escucha los avisos (no las alertas del Guardián)', async () => {
    apiMock.get.mockResolvedValue({ data: { generatedAt: GENERATED_AT, household: null } })

    const { result } = renderHook(() => useResidentHome(), { wrapper: wrapper() })

    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(apiMock.get).toHaveBeenCalledWith('/home/resident')
    expect(result.current.data?.household).toBeNull()
    expect(socket.handlers.notification.size).toBe(1)
    expect(socket.handlers.highlight.size).toBe(0)
    expect(socket.handlers.updated.size).toBe(0)
  })
})
