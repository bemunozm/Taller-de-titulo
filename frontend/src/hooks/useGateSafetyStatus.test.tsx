import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { GATE_SAFETY_POLL_MS, useGateSafetyStatus } from './useGateSafetyStatus'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

let client = createTestQueryClient()

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Avanza un tick de consulta y deja asentarse la respuesta. */
async function tick() {
  await flush(GATE_SAFETY_POLL_MS)
  await flush(50)
}

const respond = (status: string) => http.get.mockResolvedValue({ data: { status } })
const fail = () => http.get.mockRejectedValue(new Error('429'))

beforeEach(() => {
  vi.clearAllMocks()
  client = createTestQueryClient()
  vi.useFakeTimers()
})

afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

describe('useGateSafetyStatus', () => {
  it('sin `enabled` no consulta nada y vale not-configured', async () => {
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: false }), { wrapper })
    await flush(GATE_SAFETY_POLL_MS * 3)

    expect(http.get).not.toHaveBeenCalled()
    expect(result.current).toBe('not-configured')
  })

  it('con `enabled` lee GET /gate-safety/status y repite cada 3 s', async () => {
    respond('occupied')
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)

    expect(http.get).toHaveBeenCalledWith('/gate-safety/status')
    expect(http.get).toHaveBeenCalledTimes(1)
    expect(result.current).toBe('occupied')

    respond('clear')
    await tick()
    expect(http.get).toHaveBeenCalledTimes(2)
    expect(result.current).toBe('clear')
  })

  it('al apagar `enabled` deja de consultar', async () => {
    respond('clear')
    const { rerender } = renderHook(({ enabled }) => useGateSafetyStatus({ enabled }), {
      wrapper,
      initialProps: { enabled: true },
    })
    await flush(50)
    expect(http.get).toHaveBeenCalledTimes(1)

    rerender({ enabled: false })
    await flush(GATE_SAFETY_POLL_MS * 3)
    expect(http.get).toHaveBeenCalledTimes(1)
  })

  it('con la pestaña oculta no sigue consultando', async () => {
    respond('clear')
    renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)
    expect(http.get).toHaveBeenCalledTimes(1)

    focusManager.setFocused(false)
    await flush(GATE_SAFETY_POLL_MS * 3)
    expect(http.get).toHaveBeenCalledTimes(1)
  })

  it.each([[{ status: 'otra-cosa' }], [{}], [null], ['occupied']])('una respuesta bien formada pero inesperada (%j) se lee como not-configured', async (data) => {
    http.get.mockResolvedValue({ data })
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)

    expect(result.current).toBe('not-configured')
  })
})

describe('useGateSafetyStatus: fallos de la consulta', () => {
  it('si fallan las primeras solicitudes no muestra nada, por muchos que sean', async () => {
    fail()
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)
    for (let i = 0; i < 5; i += 1) await tick()

    expect(result.current).toBe('not-configured')
  })

  it('un fallo suelto conserva `occupied` y al recuperarse sigue', async () => {
    respond('occupied')
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)
    expect(result.current).toBe('occupied')

    fail()
    await tick()
    expect(result.current).toBe('occupied')
    await tick()
    expect(result.current).toBe('occupied')

    respond('occupied')
    await tick()
    fail()
    await tick()
    expect(result.current).toBe('occupied')
  })

  it('tras 3 fallos seguidos con un estado conocido pasa a no-signal, y un acierto lo limpia', async () => {
    respond('occupied')
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)

    fail()
    await tick()
    await tick()
    expect(result.current).toBe('occupied')
    await tick()
    expect(result.current).toBe('no-signal')

    respond('clear')
    await tick()
    expect(result.current).toBe('clear')
  })

  it('con `clear` conocido, 3 fallos también dan no-signal', async () => {
    respond('clear')
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)

    fail()
    await tick()
    await tick()
    await tick()
    expect(result.current).toBe('no-signal')
  })

  it('si lo último conocido era not-configured, los fallos no inventan un no-signal', async () => {
    respond('not-configured')
    const { result } = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)

    fail()
    for (let i = 0; i < 5; i += 1) await tick()

    expect(result.current).toBe('not-configured')
  })
})

describe('useGateSafetyStatus: una sola consulta compartida', () => {
  it('N consumidores montados hacen una solicitud por tick, no N', async () => {
    respond('clear')
    const consumers = [1, 2, 3, 4].map(() => renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper }))
    await flush(50)
    expect(http.get).toHaveBeenCalledTimes(1)

    await tick()
    expect(http.get).toHaveBeenCalledTimes(2)
    await tick()
    expect(http.get).toHaveBeenCalledTimes(3)
    consumers.forEach(({ result }) => expect(result.current).toBe('clear'))
  })

  it('consumidores montados en momentos distintos no suman intervalos', async () => {
    respond('clear')
    renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(1200)
    renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(800)
    renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    const before = http.get.mock.calls.length

    await flush(GATE_SAFETY_POLL_MS * 4)

    expect(http.get.mock.calls.length - before).toBeLessThanOrEqual(4)
  })

  it('sigue mientras quede un consumidor y se apaga cuando no queda ninguno', async () => {
    respond('clear')
    const first = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    const second = renderHook(() => useGateSafetyStatus({ enabled: true }), { wrapper })
    await flush(50)
    expect(http.get).toHaveBeenCalledTimes(1)

    first.unmount()
    await tick()
    expect(http.get).toHaveBeenCalledTimes(2)

    second.unmount()
    await flush(GATE_SAFETY_POLL_MS * 4)
    expect(http.get).toHaveBeenCalledTimes(2)
  })
})
