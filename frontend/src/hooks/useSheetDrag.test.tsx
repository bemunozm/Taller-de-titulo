import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHEET_EXIT_MS, useSheetDrag } from './useSheetDrag'

const SHEET_HEIGHT = 400

interface HarnessProps {
  onDismiss: () => void
  enabled?: boolean
  dismissible?: boolean
  animateExit?: boolean
}

function Harness({ onDismiss, enabled = true, dismissible = true, animateExit = false }: HarnessProps) {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const drag = useSheetDrag({ backdropRef, enabled, dismissible, animateExit, onDismiss })
  return (
    <div>
      <div ref={backdropRef} data-testid="backdrop" />
      <section ref={drag.bindSheet} {...drag.handlers} data-testid="sheet">
        <div data-testid="handle">agarradera</div>
        <div data-testid="body" data-sheet-body="">
          <p data-testid="text">texto</p>
          <input data-testid="field" aria-label="campo" />
          <button type="button" data-testid="hold" data-sheet-no-drag="">
            mantener
          </button>
        </div>
      </section>
    </div>
  )
}

function renderHarness(props: Partial<HarnessProps> = {}) {
  const onDismiss = vi.fn()
  render(<Harness onDismiss={onDismiss} {...props} />)
  const sheet = screen.getByTestId('sheet')
  sheet.getBoundingClientRect = () => ({ height: SHEET_HEIGHT, width: 320, top: 0, left: 0, right: 320, bottom: SHEET_HEIGHT, x: 0, y: 0, toJSON: () => ({}) })
  sheet.setPointerCapture = vi.fn()
  sheet.releasePointerCapture = vi.fn()
  return { onDismiss, sheet, backdrop: screen.getByTestId('backdrop') }
}

function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', element: Element, y: number, init: { pointerId?: number; x?: number } = {}) {
  fireEvent[type](element, { pointerId: init.pointerId ?? 1, pointerType: 'touch', button: 0, clientX: init.x ?? 100, clientY: y })
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

/** Arrastre lento: baja `distance` px sin prisa, para que la velocidad no cuente. */
function dragSlowly(element: Element, distance: number, startY = 100) {
  pointer('pointerDown', element, startY)
  pointer('pointerMove', element, startY + 10)
  wait(300)
  pointer('pointerMove', element, startY + 10 + distance)
  wait(300)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useSheetDrag', () => {
  it('sigue al dedo con transform directo y desvanece el fondo en proporción', () => {
    const { sheet, backdrop, onDismiss } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 100)
    pointer('pointerMove', handle, 110)
    wait(300)
    pointer('pointerMove', handle, 210)

    expect(sheet.style.transform).toBe('translateY(100px)')
    expect(sheet.style.transition).toBe('none')
    expect(backdrop.style.opacity).toBe(String(1 - 100 / SHEET_HEIGHT))
    expect(sheet.setPointerCapture).toHaveBeenCalledWith(1)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('un toque sin movimiento no arrastra ni cierra', () => {
    const { sheet, onDismiss } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 100)
    pointer('pointerMove', handle, 102)
    pointer('pointerUp', handle, 102)

    expect(sheet.style.transform).toBe('')
    expect(sheet.setPointerCapture).not.toHaveBeenCalled()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('al superar el 25 % de su alto, soltar cierra', () => {
    const { onDismiss, backdrop, sheet } = renderHarness()
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 110)
    pointer('pointerUp', handle, 220)

    expect(onDismiss).toHaveBeenCalledTimes(1)
    // Las modales cierran con su transición de salida: el transform parte de donde quedó el dedo.
    expect(sheet.style.transform).toBe('translateY(110px)')
    expect(backdrop.style.opacity).toBe('0')
  })

  it('si no supera el umbral, vuelve a su sitio sin cerrar', () => {
    const { onDismiss, sheet, backdrop } = renderHarness()
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 60)
    pointer('pointerUp', handle, 170)

    expect(onDismiss).not.toHaveBeenCalled()
    expect(sheet.style.transform).toBe('translateY(0px)')
    expect(backdrop.style.opacity).toBe('')

    wait(400)
    expect(sheet.style.transform).toBe('')
    expect(sheet.style.transition).toBe('')
  })

  it('un tirón rápido cierra aunque sea corto', () => {
    const { onDismiss } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 100)
    pointer('pointerMove', handle, 110)
    wait(10)
    pointer('pointerMove', handle, 140)
    pointer('pointerUp', handle, 140)

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('la velocidad solo cuenta en los últimos instantes: parar antes de soltar no cierra', () => {
    const { onDismiss } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 100)
    pointer('pointerMove', handle, 110)
    wait(10)
    pointer('pointerMove', handle, 140)
    wait(400)
    pointer('pointerUp', handle, 140)

    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('desde el cuerpo con el scroll arriba del todo y el dedo bajando, arrastra', () => {
    const { sheet, onDismiss } = renderHarness()
    const text = screen.getByTestId('text')

    dragSlowly(text, 120)
    pointer('pointerUp', text, 230)

    expect(sheet.style.transform).toBe('translateY(120px)')
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('desde el cuerpo con el scroll desplazado no arrastra: el gesto es scroll', () => {
    const { sheet, onDismiss } = renderHarness()
    const body = screen.getByTestId('body')
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: 40 })

    dragSlowly(screen.getByTestId('text'), 200)
    pointer('pointerUp', screen.getByTestId('text'), 310)

    expect(sheet.style.transform).toBe('')
    expect(sheet.setPointerCapture).not.toHaveBeenCalled()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('desde el cuerpo, un gesto hacia arriba se deja al scroll', () => {
    const { sheet, onDismiss } = renderHarness()
    const text = screen.getByTestId('text')

    pointer('pointerDown', text, 300)
    pointer('pointerMove', text, 250)
    pointer('pointerMove', text, 200)
    pointer('pointerUp', text, 200)

    expect(sheet.style.transform).toBe('')
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('un gesto horizontal no arrastra', () => {
    const { sheet } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 100, { x: 100 })
    pointer('pointerMove', handle, 104, { x: 180 })
    pointer('pointerMove', handle, 200, { x: 190 })

    expect(sheet.style.transform).toBe('')
  })

  it('hacia arriba desde la agarradera hay resistencia, sin tope duro', () => {
    const { sheet } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 300)
    pointer('pointerMove', handle, 290)
    wait(50)
    pointer('pointerMove', handle, 190)
    const shortPull = Number(/translateY\((-?[\d.]+)px\)/.exec(sheet.style.transform)?.[1])
    wait(50)
    pointer('pointerMove', handle, -300)
    const longPull = Number(/translateY\((-?[\d.]+)px\)/.exec(sheet.style.transform)?.[1])

    expect(shortPull).toBeLessThan(0)
    expect(shortPull).toBeGreaterThan(-100)
    expect(longPull).toBeLessThan(shortPull)
    expect(longPull).toBeGreaterThan(-490)
  })

  it('ignora un segundo puntero mientras hay un arrastre en curso', () => {
    const { sheet, onDismiss } = renderHarness()
    const handle = screen.getByTestId('handle')

    pointer('pointerDown', handle, 100)
    pointer('pointerMove', handle, 110)
    wait(300)
    pointer('pointerMove', handle, 150)
    pointer('pointerDown', handle, 100, { pointerId: 2 })
    pointer('pointerMove', handle, 500, { pointerId: 2 })
    pointer('pointerUp', handle, 500, { pointerId: 2 })

    expect(sheet.style.transform).toBe('translateY(40px)')
    expect(onDismiss).not.toHaveBeenCalled()

    wait(300)
    pointer('pointerUp', handle, 150)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('no arrastra desde un campo de texto ni desde un control marcado', () => {
    const { sheet, onDismiss } = renderHarness()

    dragSlowly(screen.getByTestId('field'), 200)
    pointer('pointerUp', screen.getByTestId('field'), 310)
    dragSlowly(screen.getByTestId('hold'), 200)
    pointer('pointerUp', screen.getByTestId('hold'), 310)

    expect(sheet.style.transform).toBe('')
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('con dismissible=false sigue al dedo pero siempre vuelve', () => {
    const { sheet, onDismiss } = renderHarness({ dismissible: false })
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 300)
    pointer('pointerUp', handle, 410)

    expect(onDismiss).not.toHaveBeenCalled()
    expect(sheet.style.transform).toBe('translateY(0px)')
  })

  it('un pointercancel (el navegador tomó el gesto) no cierra: vuelve', () => {
    const { sheet, onDismiss } = renderHarness()
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 300)
    pointer('pointerCancel', handle, 410)

    expect(onDismiss).not.toHaveBeenCalled()
    expect(sheet.style.transform).toBe('translateY(0px)')
  })

  it('desactivado (escritorio) no hace nada', () => {
    const { sheet, onDismiss } = renderHarness({ enabled: false })
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 300)
    pointer('pointerUp', handle, 410)

    expect(sheet.style.transform).toBe('')
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('una hoja en línea se desliza fuera antes de avisar que se descartó', () => {
    const { sheet, onDismiss } = renderHarness({ animateExit: true })
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 150)
    pointer('pointerUp', handle, 260)

    expect(sheet.style.transform).toBe('translateY(110%)')
    expect(onDismiss).not.toHaveBeenCalled()
    wait(SHEET_EXIT_MS - 1)
    expect(onDismiss).not.toHaveBeenCalled()
    wait(2)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('con movimiento reducido la hoja en línea se descarta sin esperar la salida', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const { onDismiss } = renderHarness({ animateExit: true })
    const handle = screen.getByTestId('handle')

    dragSlowly(handle, 150)
    pointer('pointerUp', handle, 260)

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('cancela el scroll táctil (touchmove) solo mientras arrastra', () => {
    const { sheet } = renderHarness()
    const handle = screen.getByTestId('handle')
    const touchMove = () => {
      const event = new Event('touchmove', { bubbles: true, cancelable: true })
      sheet.dispatchEvent(event)
      return event.defaultPrevented
    }

    expect(touchMove()).toBe(false)
    pointer('pointerDown', handle, 100)
    expect(touchMove()).toBe(false)
    pointer('pointerMove', handle, 130)
    expect(touchMove()).toBe(true)
    pointer('pointerUp', handle, 130)
    expect(touchMove()).toBe(false)
  })
})
