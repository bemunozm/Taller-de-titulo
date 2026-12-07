import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GateSafetyNotice } from './GateSafetyNotice'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

describe('GateSafetyNotice', () => {
  it('occupied: alerta con el título y la línea secundaria', () => {
    render(<GateSafetyNotice status="occupied" />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Hay una persona en la puerta peatonal')
    expect(alert).toHaveTextContent('El portón se mueve hacia esa puerta. Espera a que se aparte antes de abrir.')
  })

  it('no-signal: aviso de estado (no alerta) con su explicación', () => {
    render(<GateSafetyNotice status="no-signal" />)

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Sin señal de la cámara de la puerta peatonal')
    expect(screen.getByRole('status')).toHaveTextContent('No se puede confirmar que la puerta esté despejada.')
  })

  it.each(['clear', 'not-configured'] as const)('%s: no muestra nada', (status) => {
    const { container } = render(<GateSafetyNotice status={status} />)

    expect(container).toBeEmptyDOMElement()
  })
})
