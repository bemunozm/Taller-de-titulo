import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetServerClock, syncServerClock } from '@/helpers/serverClock'
import { useServerNow } from './useServerNow'

const DEVICE_NOW = new Date('2026-12-09T18:00:00.000Z')

beforeEach(() => {
  vi.useFakeTimers({ now: DEVICE_NOW })
  resetServerClock()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useServerNow', () => {
  it('sin desfase marca la hora del equipo y avanza con el intervalo', () => {
    const { result } = renderHook(() => useServerNow(1000))
    expect(result.current.getTime()).toBe(DEVICE_NOW.getTime())
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(result.current.getTime()).toBe(DEVICE_NOW.getTime() + 3000)
  })

  it('con el reloj del equipo adelantado marca la hora del servidor', () => {
    syncServerClock('2026-12-09T17:50:00.000Z')
    const { result } = renderHook(() => useServerNow(1000))
    expect(result.current.getTime()).toBe(DEVICE_NOW.getTime() - 10 * 60_000)
  })

  it('al llegar el primer desfase se corrige sin esperar al siguiente tic', () => {
    const { result } = renderHook(() => useServerNow(60_000))
    expect(result.current.getTime()).toBe(DEVICE_NOW.getTime())
    act(() => {
      syncServerClock('2026-12-09T18:04:00.000Z')
    })
    expect(result.current.getTime()).toBe(DEVICE_NOW.getTime() + 4 * 60_000)
  })

  it('al desmontar deja de escuchar', () => {
    const { unmount } = renderHook(() => useServerNow(1000))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
