import { afterEach, describe, expect, it, vi } from 'vitest'
import { isSnoozed, snoozeForDays } from './localSnooze'

const KEY = 'test-snooze'

afterEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('localSnooze', () => {
  it('sin nada guardado no está pospuesto', () => {
    expect(isSnoozed(KEY)).toBe(false)
  })

  it('queda pospuesto durante los días pedidos y después vuelve', () => {
    const now = Date.parse('2026-12-09T12:00:00.000Z')
    snoozeForDays(KEY, 7, now)
    expect(isSnoozed(KEY, now + 6 * 86_400_000)).toBe(true)
    expect(isSnoozed(KEY, now + 7 * 86_400_000 + 1)).toBe(false)
  })

  it('un valor dañado no lo pospone', () => {
    window.localStorage.setItem(KEY, 'basura')
    expect(isSnoozed(KEY)).toBe(false)
  })

  it('sin almacenamiento (modo privado) no lanza', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado')
    })
    expect(() => snoozeForDays(KEY, 1)).not.toThrow()
    expect(isSnoozed(KEY)).toBe(false)
  })
})
