import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SegmentedControl } from './SegmentedControl'

describe('SegmentedControl: total en gris (count)', () => {
  it('el total acompaña al texto y el nombre accesible lo dice', () => {
    render(
      <SegmentedControl
        aria-label="Qué ver"
        options={[
          { value: 'all', label: 'Todos', count: 48 },
          { value: 'visits', label: 'Visitas', count: 0 },
        ]}
        value="all"
        onChange={() => undefined}
      />,
    )

    expect(screen.getByRole('button', { name: 'Todos, 48' })).toHaveTextContent('48')
    // Un 0 también se muestra: "Visitas 0" es información, a diferencia del contador de atención.
    expect(screen.getByRole('button', { name: 'Visitas, 0' })).toHaveTextContent('0')
  })

  it('sin total no cambia el nombre accesible', () => {
    render(<SegmentedControl aria-label="Qué ver" options={[{ value: 'a', label: 'A' }]} value="a" onChange={() => undefined} />)

    expect(screen.getByRole('button', { name: 'A' })).toBeInTheDocument()
  })
})

describe('SegmentedControl: opción deshabilitada y descripción', () => {
  it('una opción deshabilitada no se puede elegir y el resto sí', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(
      <SegmentedControl
        aria-label="Cómo entra"
        options={[
          { value: 'residente', label: 'Residente', disabled: true },
          { value: 'visitante', label: 'Visitante' },
        ]}
        value="visitante"
        onChange={onChange}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Residente' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Residente' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Visitante' }))
    expect(onChange).toHaveBeenCalledWith('visitante')
  })

  it('el grupo se describe con el texto que se le indica', () => {
    render(
      <>
        <SegmentedControl aria-label="Cómo entra" aria-describedby="help" options={[{ value: 'a', label: 'A' }]} value="a" onChange={() => undefined} />
        <p id="help">Explicación</p>
      </>,
    )

    expect(screen.getByRole('group', { name: 'Cómo entra' })).toHaveAccessibleDescription('Explicación')
  })
})
