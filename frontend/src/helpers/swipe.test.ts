import { describe, expect, it } from 'vitest'
import { resolveSwipe } from './swipe'

describe('resolveSwipe', () => {
  it('deslizar a la izquierda avanza y a la derecha retrocede', () => {
    expect(resolveSwipe({ dx: -90, dy: 4, elapsedMs: 300 })).toBe('next')
    expect(resolveSwipe({ dx: 90, dy: -4, elapsedMs: 300 })).toBe('previous')
  })

  it('un gesto corto y lento no cambia de cámara', () => {
    expect(resolveSwipe({ dx: -40, dy: 0, elapsedMs: 400 })).toBeNull()
  })

  it('un gesto corto pero rápido sí cuenta', () => {
    expect(resolveSwipe({ dx: -40, dy: 0, elapsedMs: 60 })).toBe('next')
  })

  it('un gesto mínimo, aunque sea instantáneo, se descarta', () => {
    expect(resolveSwipe({ dx: -10, dy: 0, elapsedMs: 5 })).toBeNull()
  })

  it('un gesto mayormente vertical es scroll, no un cambio de cámara', () => {
    expect(resolveSwipe({ dx: -80, dy: 70, elapsedMs: 200 })).toBeNull()
  })
})
