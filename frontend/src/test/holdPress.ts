import { act, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * Mantiene presionado un `HoldButton` con el puntero durante `ms` y suelta.
 * Los timers falsos solo duran lo que dura la espera: el resto del test
 * (promesas, `waitFor`) sigue con el reloj real.
 */
export function holdPointer(element: HTMLElement, ms = 1000): void {
  vi.useFakeTimers()
  try {
    fireEvent.pointerDown(element, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(ms)
    })
    fireEvent.pointerUp(element, { button: 0, pointerId: 1 })
  } finally {
    vi.useRealTimers()
  }
}
