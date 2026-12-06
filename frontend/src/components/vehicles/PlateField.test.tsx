import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PlateField } from './PlateField'

interface HarnessProps {
  initial?: string
  locked?: boolean
  duplicate?: boolean
  error?: string
  onViewDuplicate?: () => void
}

function Harness({ initial = '', ...props }: HarnessProps) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <label htmlFor="plate">Patente</label>
      <PlateField id="plate" value={value} onChange={setValue} lockedHint="No se cambia" {...props} />
    </>
  )
}

describe('PlateField', () => {
  it('es un campo real: se escribe, se normaliza y se limpia al pegar', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const input = screen.getByLabelText('Patente')
    await user.click(input)
    await user.paste('kj-tr 42')

    expect(input).toHaveValue('KJTR42')
    expect(screen.getByText('Formato chileno')).toBeInTheDocument()
  })

  it('vacío: ayuda breve', () => {
    render(<Harness />)

    expect(screen.getByText('Sin guiones ni espacios')).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).toHaveAccessibleDescription('Sin guiones ni espacios')
  })

  it('escribiendo con el foco: cuenta lo que falta', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.type(screen.getByLabelText('Patente'), 'kjtr')

    expect(screen.getByText('Faltan 2 caracteres')).toBeInTheDocument()
  })

  it('una moto (5 caracteres) al salir del campo avisa "poco común" pero no marca error', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.type(screen.getByLabelText('Patente'), 'rwk58')
    await user.tab()

    expect(screen.getByText(/Formato poco común/)).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).not.toHaveAttribute('aria-invalid')
  })

  it('no admite más de 16 caracteres ni símbolos', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByLabelText('Patente'))
    await user.paste('AB-CD-12-EF-34-GH-56-IJ-78')

    expect(screen.getByLabelText('Patente')).toHaveValue('ABCD12EF34GH56IJ')
  })

  it('duplicada: el error queda en el campo, con enlace al otro vehículo', async () => {
    const onViewDuplicate = vi.fn()
    const user = userEvent.setup()
    render(<Harness initial="KJTR42" duplicate onViewDuplicate={onViewDuplicate} />)

    expect(screen.getByText(/Ya está registrada/)).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: /Ver ese vehículo/ }))
    expect(onViewDuplicate).toHaveBeenCalledTimes(1)
  })

  it('duplicada sin enlace posible: no ofrece "Ver ese vehículo"', () => {
    render(<Harness initial="KJTR42" duplicate />)

    expect(screen.getByText(/Ya está registrada/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ver ese vehículo/ })).not.toBeInTheDocument()
  })

  it('error del formulario', () => {
    render(<Harness initial="K" error="La patente debe tener entre 2 y 16 letras o números" />)

    expect(screen.getByText('La patente debe tener entre 2 y 16 letras o números')).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).toHaveAttribute('aria-invalid', 'true')
  })

  it('bloqueada: solo lectura, con la ayuda enlazada al campo', async () => {
    const user = userEvent.setup()
    render(<Harness initial="KJTR42" locked />)

    const input = screen.getByLabelText('Patente')
    expect(input).toHaveAttribute('readonly')
    expect(input).toHaveAccessibleDescription('No se cambia')
    await user.type(input, 'X')
    expect(input).toHaveValue('KJTR42')
  })
})
