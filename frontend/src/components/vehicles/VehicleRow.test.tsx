import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeVehicle, OWNER_ID } from '@/test/vehicleFixtures'
import type { VehicleView } from '@/types/index'
import { VehicleRow, type VehicleRowProps } from './VehicleRow'

// Sábado 5 de diciembre de 2026, 18:30 (hora local).
const NOW = new Date(2026, 11, 5, 18, 30)

function renderRow(vehicle: VehicleView, props: Partial<VehicleRowProps> = {}) {
  return renderWithProviders(
    <VehicleRow
      vehicle={vehicle}
      href="?vehicle=abc"
      selected={false}
      replace={false}
      now={NOW}
      gateView="all"
      canViewAll
      viewerId={null}
      {...props}
    />,
  )
}

describe('VehicleRow', () => {
  it('es un enlace con la patente, el vehículo, el propietario con su casa, el portón y el último paso', () => {
    renderRow(makeVehicle({ lastPassage: { at: new Date(2026, 11, 5, 18, 4).toISOString(), direction: 'entry' } }))

    const row = screen.getByRole('link')
    expect(row).toHaveAttribute('href', '/?vehicle=abc')
    expect(row).toHaveAttribute('data-row-id')
    expect(screen.getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    expect(screen.getByText('Toyota Corolla')).toBeInTheDocument()
    expect(screen.getByText('Blanco · 2021 · Auto')).toBeInTheDocument()
    expect(screen.getByText('Camila Rojas')).toBeInTheDocument()
    expect(screen.getByText('Casa 14')).toBeInTheDocument()
    expect(screen.getByText('Abre solo')).toBeInTheDocument()
    expect(screen.getByText('Hoy, 18:04')).toBeInTheDocument()
    expect(screen.getByText('Entró')).toBeInTheDocument()
  })

  it('sin descripción: "Sin descripción" y solo lo que se conoce en la segunda línea', () => {
    renderRow(makeVehicle({ brand: null, model: null, color: null, year: null }))

    expect(screen.getByText('Sin descripción')).toBeInTheDocument()
    expect(screen.getByText('Auto')).toBeInTheDocument()
  })

  it('sin propietario: lo dice y explica de dónde viene', () => {
    renderRow(makeVehicle({ owner: null, ownerId: null, household: null, accessLevel: 'servicio' }))

    expect(screen.getByText('Sin propietario')).toBeInTheDocument()
    expect(screen.getByText('Vehículo de servicio')).toBeInTheDocument()
    expect(screen.getByText('Portería decide')).toBeInTheDocument()
  })

  it('sin pasos: "Sin pasos aún" y cuándo se registró', () => {
    renderRow(makeVehicle({ lastPassage: null, createdAt: new Date(2026, 11, 5, 9, 0) }))

    expect(screen.getByText('Sin pasos aún')).toBeInTheDocument()
    expect(screen.getByText('Registrado hoy')).toBeInTheDocument()
  })

  it('una salida dice "Salió"', () => {
    renderRow(makeVehicle({ lastPassage: { at: new Date(2026, 11, 4, 21, 15).toISOString(), direction: 'exit' } }))

    expect(screen.getByText('Ayer, 21:15')).toBeInTheDocument()
    expect(screen.getByText('Salió')).toBeInTheDocument()
  })

  it('inactivo: "Inactivo" y atenuado, salvo seleccionado', () => {
    const { unmount } = renderRow(makeVehicle({ active: false }))
    expect(screen.getByText('Inactivo')).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveClass('opacity-60')
    unmount()

    renderRow(makeVehicle({ active: false }), { selected: true })
    expect(screen.getByRole('link')).not.toHaveClass('opacity-60')
    expect(screen.getByRole('link')).toHaveAttribute('aria-current', 'true')
  })

  it('visitante con visita vigente: la etiqueta del portón cambia según la pestaña', () => {
    const visitor = makeVehicle({ accessLevel: 'visitante', owner: null, ownerId: null, hasActiveVisit: true })
    const { unmount } = renderRow(visitor)
    expect(screen.getByText('Con visita vigente')).toBeInTheDocument()
    unmount()

    renderRow(visitor, { gateView: 'visits' })
    expect(screen.getByText('Visita vigente hoy')).toBeInTheDocument()
  })

  it('residente: se ve a sí mismo como "Tú" y a su familia como "De tu casa"', () => {
    const { unmount } = renderRow(makeVehicle(), { canViewAll: false, viewerId: OWNER_ID })
    expect(screen.getByText('Tú')).toBeInTheDocument()
    expect(screen.getByText('A tu nombre')).toBeInTheDocument()
    unmount()

    renderRow(makeVehicle({ owner: { id: 'otro', name: 'Tomás Rojas' } }), { canViewAll: false, viewerId: OWNER_ID })
    expect(screen.getByText('Tomás Rojas')).toBeInTheDocument()
    expect(screen.getByText('De tu casa')).toBeInTheDocument()
  })
})
