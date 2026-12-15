import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRowExitDelay, ROW_EXIT_MS } from './vehicleMotion'

function stubMatchMedia(matches: boolean) {
  vi.stubGlobal('matchMedia', () => ({ matches }))
}

describe('getRowExitDelay', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('con movimiento normal espera lo que dura el desvanecimiento', () => {
    stubMatchMedia(false)
    expect(getRowExitDelay()).toBe(ROW_EXIT_MS)
    expect(ROW_EXIT_MS).toBe(150)
  })

  it('con "reducir movimiento" no espera: no hay animación que esperar', () => {
    stubMatchMedia(true)
    expect(getRowExitDelay()).toBe(0)
  })
})
