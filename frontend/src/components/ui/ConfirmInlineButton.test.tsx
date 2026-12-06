import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmInlineButton } from './ConfirmInlineButton'

function renderButton(props: Partial<React.ComponentProps<typeof ConfirmInlineButton>> = {}) {
  const onConfirm = vi.fn()
  render(
    <ConfirmInlineButton confirmLabel="Confirmar entrada" onConfirm={onConfirm} {...props}>
      Registrar entrada
    </ConfirmInlineButton>,
  )
  return { onConfirm }
}

describe('ConfirmInlineButton', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('el primer toque pide confirmar y no ejecuta', async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderButton()

    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))

    expect(screen.getByRole('button', { name: 'Confirmar entrada' })).toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('al pedir confirmar es celeste por defecto y de advertencia con armedTone="warning"', async () => {
    const user = userEvent.setup()
    const { unmount } = render(
      <ConfirmInlineButton confirmLabel="Confirmar" onConfirm={vi.fn()}>
        Desactivar
      </ConfirmInlineButton>,
    )
    await user.click(screen.getByRole('button', { name: 'Desactivar' }))
    expect(screen.getByRole('button', { name: 'Confirmar' })).toHaveClass('bg-brand')
    unmount()

    render(
      <ConfirmInlineButton confirmLabel="Confirmar" armedTone="warning" onConfirm={vi.fn()}>
        Desactivar
      </ConfirmInlineButton>,
    )
    // En reposo no cambia: la advertencia solo aparece al pedir confirmar.
    expect(screen.getByRole('button', { name: 'Desactivar' })).not.toHaveClass('bg-warning')
    await user.click(screen.getByRole('button', { name: 'Desactivar' }))
    const armed = screen.getByRole('button', { name: 'Confirmar' })
    expect(armed).toHaveClass('bg-warning')
    expect(armed).not.toHaveClass('bg-brand')
  })

  it('el segundo toque ejecuta una sola vez y vuelve al reposo', async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderButton()

    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar entrada' }))

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
  })

  it('anuncia la confirmación en una región con aria-live', async () => {
    const user = userEvent.setup()
    renderButton()

    expect(screen.getByRole('status')).toHaveTextContent('')
    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))

    expect(screen.getByRole('status')).toHaveTextContent('Confirmar entrada')
  })

  describe('con reloj simulado', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
    })

    it('vuelve al reposo a los 4 segundos sin ejecutar', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { onConfirm } = renderButton()

      await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))
      expect(screen.getByRole('button', { name: 'Confirmar entrada' })).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(4100)
      })

      expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
      expect(onConfirm).not.toHaveBeenCalled()
    })

    it('respeta un tiempo de confirmación propio', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      renderButton({ resetAfterMs: 1000 })

      await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))
      act(() => {
        vi.advanceTimersByTime(1100)
      })

      expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
    })
  })

  it('Escape cancela la confirmación', async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderButton()

    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await user.keyboard('{Escape}')

    expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('perder el foco cancela la confirmación', async () => {
    const user = userEvent.setup()
    render(
      <>
        <ConfirmInlineButton confirmLabel="Confirmar entrada" onConfirm={vi.fn()}>
          Registrar entrada
        </ConfirmInlineButton>
        <button type="button">Otro</button>
      </>,
    )

    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await user.click(screen.getByRole('button', { name: 'Otro' }))

    expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
  })

  it('se opera con el teclado (Enter dos veces)', async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderButton()

    await user.tab()
    await user.keyboard('{Enter}')
    await user.keyboard('{Enter}')

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('ocupado: muestra el texto de espera, queda bloqueado y no ejecuta', async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderButton({ busy: true, busyLabel: 'Registrando…' })

    const button = screen.getByRole('button', { name: 'Registrando…' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    await user.click(button)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('deshabilitado: no pide confirmación', async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderButton({ disabled: true })

    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))

    expect(screen.queryByRole('button', { name: 'Confirmar entrada' })).not.toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
