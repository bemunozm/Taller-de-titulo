import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIN_PANEL_HEIGHT_PX, PANEL_VIEWPORT_MARGIN_PX, panelMaxHeight } from '@/hooks/useMatchedHeight'
import { ListDetailLayout } from './ListDetailLayout'

const observers = vi.hoisted(() => ({ callbacks: [] as Array<() => void> }))

class FakeResizeObserver {
  constructor(callback: () => void) {
    observers.callbacks.push(callback)
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let listHeight = 900
const VIEWPORT_HEIGHT = 800
const VIEWPORT_PANEL = VIEWPORT_HEIGHT - PANEL_VIEWPORT_MARGIN_PX

beforeEach(() => {
  observers.callbacks = []
  listHeight = 900
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('innerHeight', VIEWPORT_HEIGHT)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height: listHeight }) as DOMRect)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderLayout(isDesktop = true) {
  return render(
    <ListDetailLayout
      isDesktop={isDesktop}
      list={<p>La lista</p>}
      detail={<aside aria-label="Detalle">El panel</aside>}
      placeholder="Elige algo."
    />,
  )
}

const detailColumn = () => screen.getByRole('complementary', { name: 'Detalle' }).parentElement as HTMLElement

describe('panelMaxHeight', () => {
  it('es el mayor entre la lista y lo que cabe en la ventana, y no hay tope hasta medir', () => {
    expect(panelMaxHeight(900, 800)).toBe(900)
    expect(panelMaxHeight(120, 800)).toBe(800 - PANEL_VIEWPORT_MARGIN_PX)
    expect(panelMaxHeight(null, 800)).toBeUndefined()
  })

  it('una ventana muy baja deja al menos el mínimo', () => {
    expect(panelMaxHeight(120, 300)).toBe(MIN_PANEL_HEIGHT_PX)
  })
})

describe('ListDetailLayout', () => {
  it('en PC una lista más alta que la ventana marca el tope del panel', () => {
    renderLayout()

    expect(detailColumn().style.maxHeight).toBe('900px')
  })

  it('una lista corta no encoge el panel: ocupa lo que cabe en la ventana', () => {
    listHeight = 160
    renderLayout()

    expect(detailColumn().style.maxHeight).toBe(`${VIEWPORT_PANEL}px`)
  })

  it('sigue a la ventana cuando cambia de alto', () => {
    listHeight = 160
    renderLayout()

    vi.stubGlobal('innerHeight', 1000)
    act(() => window.dispatchEvent(new Event('resize')))

    expect(detailColumn().style.maxHeight).toBe(`${1000 - PANEL_VIEWPORT_MARGIN_PX}px`)
  })

  it('sigue a la lista cuando crece o se encoge (ResizeObserver)', () => {
    renderLayout()
    expect(detailColumn().style.maxHeight).toBe('900px')

    listHeight = 1300
    act(() => observers.callbacks.forEach((callback) => callback()))
    expect(detailColumn().style.maxHeight).toBe('1300px')

    listHeight = 500
    act(() => observers.callbacks.forEach((callback) => callback()))
    expect(detailColumn().style.maxHeight).toBe(`${VIEWPORT_PANEL}px`)
  })

  it('el panel es una columna flex: el cuerpo hace scroll por dentro y el pie queda a la vista', () => {
    renderLayout()

    expect(detailColumn()).toHaveClass('flex', 'flex-col')
  })

  it('sin detalle elegido muestra el recuadro de ayuda', () => {
    render(<ListDetailLayout isDesktop list={<p>La lista</p>} detail={null} placeholder="Elige algo." />)

    expect(screen.getByText('Elige algo.')).toBeInTheDocument()
  })

  it('en celular no mide nada y el detalle va directo, sin columna', () => {
    renderLayout(false)

    expect(observers.callbacks).toHaveLength(0)
    expect(screen.getByRole('complementary', { name: 'Detalle' }).parentElement?.style.maxHeight).toBe('')
    expect(screen.queryByText('Elige algo.')).not.toBeInTheDocument()
  })
})
