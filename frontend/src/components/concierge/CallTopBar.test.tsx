import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { KIOSK_END_CALL_CONFIRM_MS } from '@/helpers/kioskTimings'
import { CallTopBar } from './CallTopBar'

function renderBar(props: Partial<React.ComponentProps<typeof CallTopBar>> = {}) {
  const onHangUp = vi.fn()
  const onLeave = vi.fn()
  const view = render(
    <CallTopBar house="A-303" isConnected callEnded={false} onHangUp={onHangUp} onLeave={onLeave} {...props} />,
  )
  return { onHangUp, onLeave, ...view }
}

describe('CallTopBar', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('muestra la casa marcada', () => {
    renderBar()

    expect(screen.getByText('Casa A-303')).toBeInTheDocument()
  })

  it('un toque en "Terminar llamada" solo pide confirmar', () => {
    const { onHangUp } = renderBar()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))

    expect(screen.getByText('¿Terminar la llamada?')).toBeInTheDocument()
    expect(onHangUp).not.toHaveBeenCalled()
  })

  it('"Sí, terminar" cuelga una sola vez y cierra la pregunta', () => {
    const { onHangUp } = renderBar()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, terminar' }))

    expect(onHangUp).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('¿Terminar la llamada?')).not.toBeInTheDocument()
  })

  it('"Seguir" cancela sin colgar', () => {
    const { onHangUp } = renderBar()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Seguir' }))

    expect(screen.queryByText('¿Terminar la llamada?')).not.toBeInTheDocument()
    expect(onHangUp).not.toHaveBeenCalled()
  })

  it('se revierte solo tras el plazo, sin colgar', () => {
    const { onHangUp } = renderBar()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    act(() => {
      vi.advanceTimersByTime(KIOSK_END_CALL_CONFIRM_MS - 1)
    })
    expect(screen.getByText('¿Terminar la llamada?')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.queryByText('¿Terminar la llamada?')).not.toBeInTheDocument()
    expect(onHangUp).not.toHaveBeenCalled()
  })

  it('si la llamada se cierra mientras se pregunta, la pregunta desaparece', () => {
    const { rerender, onHangUp, onLeave } = renderBar()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    rerender(<CallTopBar house="A-303" isConnected={false} callEnded onHangUp={onHangUp} onLeave={onLeave} />)

    expect(screen.queryByText('¿Terminar la llamada?')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeInTheDocument()
  })

  it('sin llamada viva ofrece "Cambiar Casa" con un solo toque', () => {
    const { onLeave } = renderBar({ isConnected: false })

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar Casa' }))

    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('terminada la llamada, "Volver al inicio" sale con un solo toque', () => {
    const { onLeave } = renderBar({ isConnected: false, callEnded: true })

    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))

    expect(onLeave).toHaveBeenCalledTimes(1)
  })
})
