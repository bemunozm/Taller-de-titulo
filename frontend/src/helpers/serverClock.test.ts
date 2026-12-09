import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getServerOffsetMs,
  resetServerClock,
  serverNowIso,
  serverNowMs,
  subscribeServerClock,
  syncServerClock,
  syncServerClockFrom,
} from './serverClock'

const DEVICE_NOW = new Date('2026-12-09T18:00:00.000Z')

beforeEach(() => {
  vi.useFakeTimers({ now: DEVICE_NOW })
  resetServerClock()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('serverClock', () => {
  it('sin ninguna hora del servidor usa la del equipo', () => {
    expect(getServerOffsetMs()).toBe(0)
    expect(serverNowMs()).toBe(DEVICE_NOW.getTime())
  })

  it('con el reloj del equipo ADELANTADO, la hora del servidor queda atrás', () => {
    syncServerClock('2026-12-09T17:55:00.000Z')
    expect(getServerOffsetMs()).toBe(-5 * 60_000)
    expect(serverNowMs()).toBe(DEVICE_NOW.getTime() - 5 * 60_000)
    expect(serverNowIso()).toBe('2026-12-09T17:55:00.000Z')
  })

  it('con el reloj del equipo ATRASADO, la hora del servidor va adelante', () => {
    syncServerClock('2026-12-09T18:02:00.000Z')
    expect(serverNowMs()).toBe(DEVICE_NOW.getTime() + 2 * 60_000)
  })

  it('sigue el paso del tiempo con el mismo desfase', () => {
    syncServerClock('2026-12-09T18:01:00.000Z')
    vi.advanceTimersByTime(30_000)
    expect(serverNowMs()).toBe(DEVICE_NOW.getTime() + 30_000 + 60_000)
  })

  it('ignora una hora ausente o inválida', () => {
    syncServerClock('2026-12-09T18:01:00.000Z')
    syncServerClock(undefined)
    syncServerClock(42)
    syncServerClock('no es una fecha')
    expect(getServerOffsetMs()).toBe(60_000)
  })

  it('lee serverNow de una respuesta o evento, y no se rompe con otra forma', () => {
    syncServerClockFrom({ unread: 1, serverNow: '2026-12-09T18:00:10.000Z' })
    expect(getServerOffsetMs()).toBe(10_000)
    syncServerClockFrom(null)
    syncServerClockFrom([1, 2])
    syncServerClockFrom('texto')
    expect(getServerOffsetMs()).toBe(10_000)
  })

  it('avisa a la pantalla solo cuando el desfase cambia de verdad (no por la latencia)', () => {
    const listener = vi.fn()
    const off = subscribeServerClock(listener)
    syncServerClock('2026-12-09T18:00:00.200Z')
    expect(listener).not.toHaveBeenCalled()
    syncServerClock('2026-12-09T18:03:00.000Z')
    expect(listener).toHaveBeenCalledTimes(1)
    off()
    syncServerClock('2026-12-09T18:09:00.000Z')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
