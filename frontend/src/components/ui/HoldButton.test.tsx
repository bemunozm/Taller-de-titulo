import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { TruckIcon } from '@heroicons/react/24/outline'
import { HoldButton } from './HoldButton'

afterEach(() => {
  vi.useRealTimers()
})

function setup(props: Partial<Parameters<typeof HoldButton>[0]> = {}) {
  const onConfirm = vi.fn()
  render(<HoldButton label="Portón vehicular" icon={TruckIcon} onConfirm={onConfirm} {...props} />)
  return { onConfirm, button: screen.getByRole('button', { name: /Portón vehicular/ }) }
}

describe('HoldButton', () => {
  it('muestra la ayuda y no confirma con un toque corto', () => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup()
    expect(button).toHaveTextContent('Mantén presionado para abrir')

    fireEvent.pointerDown(button, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    fireEvent.pointerUp(button, { button: 0, pointerId: 1 })
    fireEvent.click(button)
    act(() => {
      vi.advanceTimersByTime(2000)
    })

    expect(onConfirm).not.toHaveBeenCalled()
    expect(button).toHaveTextContent('Mantén presionado para abrir')
  })

  it('confirma una sola vez al mantener presionado el tiempo completo y cambia la ayuda', () => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup()

    fireEvent.pointerDown(button, { button: 0, pointerId: 1 })
    expect(button).toHaveTextContent('Sigue presionando…')
    expect(button).toHaveAttribute('data-holding', 'true')
    act(() => {
      vi.advanceTimersByTime(999)
    })
    expect(onConfirm).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(button).toHaveAttribute('data-holding', 'false')

    fireEvent.pointerUp(button, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('soltar antes de tiempo cancela', () => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup()

    fireEvent.pointerDown(button, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    fireEvent.pointerUp(button, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(1000)
    })

    expect(onConfirm).not.toHaveBeenCalled()
    expect(button).toHaveAttribute('data-holding', 'false')
  })

  it('perder el puntero (pointercancel) o salir del botón cancela', () => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup()

    fireEvent.pointerDown(button, { button: 0, pointerId: 1 })
    fireEvent.pointerCancel(button, { pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(onConfirm).not.toHaveBeenCalled()

    // En jsdom el rectángulo del botón es 0x0: un punto lejano queda fuera.
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 })
    fireEvent.pointerMove(button, { clientX: 200, clientY: 200, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('ignora el botón secundario del ratón', () => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup()

    fireEvent.pointerDown(button, { button: 2, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it.each([' ', 'Enter'])('con teclado, mantener %j confirma y soltar antes cancela', (key) => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup()

    fireEvent.keyDown(button, { key })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    fireEvent.keyUp(button, { key })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(onConfirm).not.toHaveBeenCalled()

    fireEvent.keyDown(button, { key })
    // Las repeticiones del teclado no reinician la espera.
    fireEvent.keyDown(button, { key, repeat: true })
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('usa holdMs a medida', () => {
    vi.useFakeTimers()
    const { onConfirm, button } = setup({ holdMs: 400 })

    fireEvent.pointerDown(button, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('deshabilitado o en espera no arranca y muestra el texto de espera', () => {
    vi.useFakeTimers()
    const disabled = setup({ disabled: true })
    fireEvent.pointerDown(disabled.button, { button: 0, pointerId: 1 })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(disabled.onConfirm).not.toHaveBeenCalled()
    expect(disabled.button).toBeDisabled()
  })

  it('en espera muestra busyText en lugar de la ayuda', () => {
    const { button, onConfirm } = setup({ busy: true, busyText: 'Orden enviada. Espera un momento…' })
    expect(button).toBeDisabled()
    expect(button).toHaveTextContent('Orden enviada. Espera un momento…')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('anuncia el resultado en una región aria-live', () => {
    setup({ statusMessage: 'Orden enviada' })
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Orden enviada')
    expect(status).toHaveAttribute('aria-live', 'polite')
  })

  it('cancela el timer al desmontar', () => {
    vi.useFakeTimers()
    const onConfirm = vi.fn()
    const { unmount } = render(<HoldButton label="Abrir" onConfirm={onConfirm} />)
    fireEvent.pointerDown(screen.getByRole('button'), { button: 0, pointerId: 1 })
    unmount()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
