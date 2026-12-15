import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { swipeSheetDown } from '@/test/swipeSheet'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader, type BottomSheetSize } from './BottomSheet'

function stubViewport({ desktop, reducedMotion = false }: { desktop: boolean; reducedMotion?: boolean }) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reducedMotion : query.includes('min-width: 1024px') ? desktop : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

interface DemoProps {
  open?: boolean
  onClose?: () => void
  dismissible?: boolean
  initialFocus?: 'panel' | 'first-control'
  showClose?: boolean
  hideTitle?: boolean
}

function Demo({ open = true, onClose = vi.fn(), dismissible, initialFocus, showClose, hideTitle }: DemoProps) {
  return (
    <BottomSheet open={open} onClose={onClose} dismissible={dismissible} initialFocus={initialFocus}>
      <BottomSheetHeader title="Nueva visita" description="Completa los datos" showClose={showClose} hideTitle={hideTitle} />
      <BottomSheetBody>
        <label>
          Nombre
          <input />
        </label>
      </BottomSheetBody>
      <BottomSheetFooter>
        <button type="button">Guardar</button>
      </BottomSheetFooter>
    </BottomSheet>
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('BottomSheet', () => {
  it('es un diálogo modal nombrado por su título y descrito por su texto de apoyo', async () => {
    stubViewport({ desktop: false })
    render(<Demo />)

    const dialog = await screen.findByRole('dialog', { name: 'Nueva visita' })
    expect(dialog).toHaveAccessibleDescription('Completa los datos')
  })

  it('cerrado no renderiza nada', () => {
    stubViewport({ desktop: false })
    render(<Demo open={false} />)

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape cierra', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    render(<Demo onClose={onClose} />)
    await screen.findByRole('dialog')

    await userEvent.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('el botón de cerrar tiene nombre accesible y cierra', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    render(<Demo onClose={onClose} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Cerrar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('tocar el fondo cierra', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    render(<Demo onClose={onClose} />)
    const dialog = await screen.findByRole('dialog')
    const backdrop = dialog.parentElement?.querySelector('[data-headlessui-state]:not([role="dialog"])')
    expect(backdrop).toBeTruthy()

    await userEvent.click(backdrop as Element)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('con dismissible=false ni Escape, ni el botón, ni el fondo cierran', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    render(<Demo onClose={onClose} dismissible={false} />)
    const dialog = await screen.findByRole('dialog')
    const backdrop = dialog.parentElement?.querySelector('[data-headlessui-state]:not([role="dialog"])')

    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    await userEvent.click(backdrop as Element)

    expect(onClose).not.toHaveBeenCalled()
  })

  it('showClose={false} quita el botón de cerrar de la cabecera', async () => {
    stubViewport({ desktop: false })
    render(<Demo showClose={false} />)
    await screen.findByRole('dialog')

    expect(screen.queryByRole('button', { name: 'Cerrar' })).toBeNull()
  })

  it('con hideTitle el título sigue nombrando el diálogo pero no se ve', async () => {
    stubViewport({ desktop: false })
    render(<Demo hideTitle />)

    const title = (await screen.findByRole('dialog', { name: 'Nueva visita' })).querySelector('.sr-only')
    expect(title).toHaveTextContent('Nueva visita')
  })

  it('el foco inicial parte en la hoja y no en un campo (no abre el teclado sin querer)', async () => {
    stubViewport({ desktop: false })
    render(<Demo />)

    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(document.activeElement).toBe(dialog.querySelector('[data-layout]')))
  })

  it('con initialFocus="first-control" el foco no se fija en la hoja (Headless UI elige el primer control)', async () => {
    stubViewport({ desktop: false })
    render(<Demo initialFocus="first-control" />)

    const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]')
    await act(async () => undefined)
    // jsdom no calcula visibilidad, así que Headless UI no llega a enfocar un control: se comprueba lo que depende de la hoja.
    expect(document.activeElement).not.toBe(panel)
  })

  it('devuelve el foco a quien abrió la hoja al cerrarse', async () => {
    stubViewport({ desktop: false })
    function Host() {
      return (
        <>
          <button type="button" onClick={() => undefined}>
            Abrir
          </button>
          <Demo open={false} />
        </>
      )
    }
    const { rerender } = render(<Host />)
    const trigger = screen.getByRole('button', { name: 'Abrir' })
    trigger.focus()

    rerender(
      <>
        <button type="button">Abrir</button>
        <Demo open />
      </>,
    )
    await screen.findByRole('dialog')
    rerender(
      <>
        <button type="button">Abrir</button>
        <Demo open={false} />
      </>,
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement?.textContent).toBe('Abrir')
  })

  describe('celular', () => {
    it('se ancla abajo con agarradera, esquinas superiores redondeadas y alto máximo en dvh', async () => {
      stubViewport({ desktop: false })
      render(<Demo />)

      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]')
      expect(panel).toHaveAttribute('data-layout', 'mobile')
      expect(panel).toHaveClass('rounded-t-[22px]', 'w-full')
      expect(panel?.className).toContain('92dvh')
      expect(panel?.className).not.toContain('vh]')
      expect(panel?.querySelector('[aria-hidden="true"].touch-none')).toBeTruthy()
    })

    it('cerrar deslizando hacia abajo llama a onClose', async () => {
      stubViewport({ desktop: false })
      const onClose = vi.fn()
      render(<Demo onClose={onClose} />)
      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]') as HTMLElement
      panel.getBoundingClientRect = () => ({ height: 400, width: 320, top: 0, left: 0, right: 320, bottom: 400, x: 0, y: 0, toJSON: () => ({}) })
      const handle = panel.querySelector('[aria-hidden="true"].touch-none') as HTMLElement

      fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 110 })
      fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 260 })
      fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 260 })

      expect(panel.style.transform).toBe('translateY(150px)')
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('con dismissible=false el arrastre no cierra y la hoja vuelve', async () => {
      stubViewport({ desktop: false })
      const onClose = vi.fn()
      render(<Demo onClose={onClose} dismissible={false} />)
      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]') as HTMLElement
      panel.getBoundingClientRect = () => ({ height: 400, width: 320, top: 0, left: 0, right: 320, bottom: 400, x: 0, y: 0, toJSON: () => ({}) })
      const handle = panel.querySelector('[aria-hidden="true"].touch-none') as HTMLElement

      fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 110 })
      fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 300 })
      fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 300 })

      expect(onClose).not.toHaveBeenCalled()
      expect(panel.style.transform).toBe('translateY(0px)')
    })

    it('solo hay scroll vertical y solo dentro del cuerpo; cabecera y pie quedan fijos', async () => {
      stubViewport({ desktop: false })
      render(<Demo />)

      const dialog = await screen.findByRole('dialog')
      const panel = dialog.querySelector('[data-layout]')
      const body = dialog.querySelector('[data-sheet-body]')
      expect(panel).toHaveClass('overflow-hidden')
      expect(body).toHaveClass('overflow-y-auto', 'overflow-x-hidden', 'overscroll-contain', 'min-w-0')
      expect(dialog.querySelector('header')).toHaveClass('shrink-0')
      expect(dialog.querySelector('footer')).toHaveClass('shrink-0')
    })

    it('entra y sale solo con translate y opacity, con la curva de la hoja y menos tiempo al cerrar', async () => {
      stubViewport({ desktop: false })
      render(<Demo />)

      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]')
      expect(panel).toHaveClass('transition-[translate,opacity]', 'ease-(--ease-sheet)', 'duration-300', 'data-leave:duration-220')
      expect(panel).toHaveClass('data-closed:translate-y-full', 'data-closed:opacity-0')
    })

    it('con movimiento reducido no hay desplazamiento, solo opacidad', async () => {
      stubViewport({ desktop: false, reducedMotion: true })
      render(<Demo />)

      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]')
      expect(panel).toHaveClass('motion-reduce:data-closed:translate-y-0', 'motion-reduce:transition-opacity')
    })
  })

  describe('escritorio', () => {
    it('es un diálogo centrado sin agarradera y sin arrastre', async () => {
      stubViewport({ desktop: true })
      const onClose = vi.fn()
      render(<Demo onClose={onClose} />)

      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]') as HTMLElement
      expect(panel).toHaveAttribute('data-layout', 'desktop')
      expect(panel).toHaveClass('rounded-[22px]')
      expect(panel).not.toHaveClass('rounded-t-[22px]')
      expect(panel.querySelector('[aria-hidden="true"].touch-none')).toBeNull()

      fireEvent.pointerDown(panel, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(panel, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: 400 })
      fireEvent.pointerUp(panel, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: 400 })
      expect(panel.style.transform).toBe('')
      expect(onClose).not.toHaveBeenCalled()
    })

    it('el ancho en escritorio lo da `size`', async () => {
      stubViewport({ desktop: true })
      render(
        <BottomSheet open onClose={vi.fn()} size="xl">
          <BottomSheetHeader title="Ancha" />
        </BottomSheet>,
      )

      const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]')
      expect(panel?.className).toContain('max-w-[940px]')
    })
  })

  it('cierra con el mismo gesto tras reabrirse (el transform en línea no se arrastra de una apertura a otra)', async () => {
    stubViewport({ desktop: false })
    const { rerender } = render(<Demo open />)
    const first = (await screen.findByRole('dialog')).querySelector('[data-layout]') as HTMLElement
    first.style.transform = 'translateY(150px)'

    rerender(<Demo open={false} />)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    rerender(<Demo open />)

    const second = (await screen.findByRole('dialog')).querySelector('[data-layout]') as HTMLElement
    expect(second.style.transform).toBe('')
    await act(async () => undefined)
  })
})

describe('BottomSheet: guardia de cierre, ancho "wide" y pantalla completa', () => {
  function Guarded({ onClose, onCloseAttempt }: { onClose: () => void; onCloseAttempt?: () => void }) {
    return (
      <BottomSheet open onClose={onClose} onCloseAttempt={onCloseAttempt}>
        <BottomSheetHeader title="Patentes" />
        <BottomSheetBody>contenido</BottomSheetBody>
      </BottomSheet>
    )
  }

  it('con onCloseAttempt, Escape, el botón y el fondo no cierran: preguntan', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    const onCloseAttempt = vi.fn()
    render(<Guarded onClose={onClose} onCloseAttempt={onCloseAttempt} />)
    const dialog = await screen.findByRole('dialog')
    const backdrop = dialog.parentElement?.querySelector('[data-headlessui-state]:not([role="dialog"])')

    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    await userEvent.click(backdrop as Element)

    expect(onCloseAttempt).toHaveBeenCalledTimes(3)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('con onCloseAttempt el gesto de cerrar devuelve la hoja a su sitio y pregunta', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    const onCloseAttempt = vi.fn()
    render(<Guarded onClose={onClose} onCloseAttempt={onCloseAttempt} />)

    const panel = swipeSheetDown(await screen.findByRole('dialog'))

    expect(onCloseAttempt).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(panel.style.transform).toBe('')
    await act(async () => undefined)
  })

  it('sin onCloseAttempt todo sigue cerrando como siempre', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    render(<Guarded onClose={onClose} />)
    await screen.findByRole('dialog')

    await userEvent.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('con dismissible=false la guardia tampoco se dispara', async () => {
    stubViewport({ desktop: false })
    const onCloseAttempt = vi.fn()
    render(
      <BottomSheet open onClose={vi.fn()} dismissible={false} onCloseAttempt={onCloseAttempt}>
        <BottomSheetHeader title="Patentes" />
      </BottomSheet>,
    )
    await screen.findByRole('dialog')

    await userEvent.keyboard('{Escape}')

    expect(onCloseAttempt).not.toHaveBeenCalled()
  })

  it('el ancho "wide" admite el editor junto a los ajustes', async () => {
    stubViewport({ desktop: true })
    const size: BottomSheetSize = 'wide'
    render(
      <BottomSheet open onClose={vi.fn()} size={size}>
        <BottomSheetHeader title="Patentes" />
      </BottomSheet>,
    )

    const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]')
    expect(panel?.className).toContain('max-w-[1180px]')
  })

  it('en celular a pantalla completa ocupa todo el alto, sin agarradera ni gesto de cierre', async () => {
    stubViewport({ desktop: false })
    const onClose = vi.fn()
    render(
      <BottomSheet open onClose={onClose} mobileLayout="fullscreen">
        <BottomSheetHeader title="Patentes" />
        <BottomSheetBody>contenido</BottomSheetBody>
      </BottomSheet>,
    )

    const dialog = await screen.findByRole('dialog')
    const panel = dialog.querySelector('[data-layout]') as HTMLElement
    expect(panel.className).toContain('h-full')
    expect(panel.className).not.toContain('rounded-t-[22px]')
    expect(panel.querySelector('[aria-hidden="true"].touch-none')).toBeNull()
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument()
  })

  it('en escritorio mobileLayout="fullscreen" no cambia la hoja', async () => {
    stubViewport({ desktop: true })
    render(
      <BottomSheet open onClose={vi.fn()} mobileLayout="fullscreen">
        <BottomSheetHeader title="Patentes" />
      </BottomSheet>,
    )

    const panel = (await screen.findByRole('dialog')).querySelector('[data-layout]') as HTMLElement
    expect(panel.dataset.layout).toBe('desktop')
    expect(panel.className).toContain('rounded-[22px]')
  })
})
