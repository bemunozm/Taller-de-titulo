import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_VEHICLE_FILTERS, type VehicleFilters } from '@/helpers/vehicleFilters'
import { makeStats } from '@/test/vehicleFixtures'
import { VehicleFilterBar } from './VehicleFilterBar'

function setup(filters: VehicleFilters = DEFAULT_VEHICLE_FILTERS, isDesktop = true, stats = makeStats()) {
  const onChange = vi.fn()
  render(<VehicleFilterBar filters={filters} stats={stats} isDesktop={isDesktop} onChange={onChange} />)
  return onChange
}

describe('VehicleFilterBar (PC)', () => {
  it('pestañas con sus totales, chip de inactivos y orden por actividad', () => {
    setup()

    expect(screen.getByRole('button', { name: 'Todos, 48' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Residentes, 38' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: /Inactivos/ })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('combobox', { name: 'Ordenar vehículos' })).toHaveValue('activity')
    const options = screen.getAllByRole('option').map((option) => option.textContent)
    expect(options).toEqual(['Actividad reciente', 'Patente, de la A a la Z', 'Registrados hace poco'])
  })

  it('elegir una pestaña, el chip y el orden', async () => {
    const user = userEvent.setup()
    const onChange = setup()

    await user.click(screen.getByRole('button', { name: 'Servicio, 4' }))
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_VEHICLE_FILTERS, group: 'service' })

    await user.click(screen.getByRole('button', { name: /Inactivos/ }))
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_VEHICLE_FILTERS, inactive: true })

    await user.selectOptions(screen.getByRole('combobox', { name: 'Ordenar vehículos' }), 'recent')
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_VEHICLE_FILTERS, sort: 'recent' })
  })

  it('"Todos" quita el grupo', async () => {
    const user = userEvent.setup()
    const onChange = setup({ ...DEFAULT_VEHICLE_FILTERS, group: 'visits' })

    await user.click(screen.getByRole('button', { name: 'Todos, 48' }))

    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_VEHICLE_FILTERS, group: null })
  })

  it('sin inactivos el chip no aparece, salvo que esté activado', () => {
    const { unmount } = render(
      <VehicleFilterBar filters={DEFAULT_VEHICLE_FILTERS} stats={makeStats({ inactive: 0 })} isDesktop onChange={vi.fn()} />,
    )
    expect(screen.queryByRole('button', { name: /Inactivos/ })).not.toBeInTheDocument()
    unmount()

    render(<VehicleFilterBar filters={{ ...DEFAULT_VEHICLE_FILTERS, inactive: true }} stats={makeStats({ inactive: 0 })} isDesktop onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: /Inactivos/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('mientras llegan los totales las pestañas se ven sin número', () => {
    render(<VehicleFilterBar filters={DEFAULT_VEHICLE_FILTERS} stats={undefined} isDesktop onChange={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Todos' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Inactivos/ })).not.toBeInTheDocument()
  })
})

describe('VehicleFilterBar (celular)', () => {
  it('cuenta los vehículos del grupo y ofrece ver los inactivos como texto', async () => {
    const user = userEvent.setup()
    const onChange = setup({ ...DEFAULT_VEHICLE_FILTERS, group: 'visits' }, false)

    expect(screen.getByText('6 vehículos')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver 3 inactivos' }))
    expect(onChange).toHaveBeenLastCalledWith({ group: 'visits', inactive: true, sort: 'activity' })
  })

  it('con inactivos activados: cuenta inactivos y vuelve con "Ver todos"', async () => {
    const user = userEvent.setup()
    const onChange = setup({ ...DEFAULT_VEHICLE_FILTERS, inactive: true }, false)

    expect(screen.getByText('3 inactivos')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_VEHICLE_FILTERS, inactive: false })
  })

  it('el orden sigue disponible', () => {
    setup(DEFAULT_VEHICLE_FILTERS, false)

    expect(screen.getByRole('combobox', { name: 'Ordenar vehículos' })).toBeInTheDocument()
  })
})
