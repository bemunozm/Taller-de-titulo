import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PreferenceSwitch } from './PreferenceSwitch'

describe('PreferenceSwitch', () => {
  it('es un interruptor con nombre y estado, y cambia al tocarlo', async () => {
    const onChange = vi.fn()
    render(<PreferenceSwitch checked={false} onChange={onChange} label="Llegó una visita, dentro de Vigilia" />)
    const toggle = screen.getByRole('switch', { name: 'Llegó una visita, dentro de Vigilia' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('apagado desde encendido manda false', async () => {
    const onChange = vi.fn()
    render(<PreferenceSwitch checked onChange={onChange} label="x" />)
    await userEvent.click(screen.getByRole('switch'))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('un aviso bloqueado se lee activado, sigue enfocable y no responde al toque', async () => {
    const onChange = vi.fn()
    render(<PreferenceSwitch checked locked onChange={onChange} label="Vehículo esperando respuesta" />)
    const toggle = screen.getByRole('switch', { name: 'Vehículo esperando respuesta' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(toggle).toHaveAttribute('aria-disabled', 'true')
    expect(toggle).not.toBeDisabled()
    toggle.focus()
    expect(toggle).toHaveFocus()
    await userEvent.click(toggle)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('el área táctil mide al menos 44 px', () => {
    render(<PreferenceSwitch checked onChange={vi.fn()} label="x" />)
    expect(screen.getByRole('switch').className).toContain('min-h-11')
  })
})
