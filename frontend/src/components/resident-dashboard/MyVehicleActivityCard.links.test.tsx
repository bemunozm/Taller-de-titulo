import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { PlateDetection } from '@/api/DetectionsAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeVehicle } from '@/test/vehicleFixtures'
import { MyVehicleActivityCard } from './MyVehicleActivityCard'

describe('MyVehicleActivityCard: enlaces', () => {
  it('sin vehículos, "Registrar vehículo" abre el formulario en /vehicles (antes iba a una ruta que no existe)', () => {
    renderWithProviders(<MyVehicleActivityCard myVehicles={[]} myDetections={[]} loading={false} />)

    const link = screen.getByRole('link', { name: 'Registrar vehículo' })
    expect(link).toHaveAttribute('href', '/vehicles?new=1')
    expect(screen.getByRole('link', { name: 'Ver vehículos' })).toHaveAttribute('href', '/vehicles')
  })

  it('con muchas detecciones el botón dice lo que hace: lleva a los vehículos, no a una vista de detecciones', () => {
    const detections = Array.from({ length: 6 }, (_, index) => ({
      id: `d-${index}`,
      plate: 'KJTR42',
      createdAt: new Date().toISOString(),
      det_confidence: 0.9,
    })) as unknown as PlateDetection[]
    renderWithProviders(<MyVehicleActivityCard myVehicles={[makeVehicle()]} myDetections={detections} loading={false} />)

    const link = screen.getByRole('link', { name: 'Ver mis vehículos' })
    expect(link).toHaveAttribute('href', '/vehicles')
    expect(screen.queryByText(/Ver todas las detecciones/)).not.toBeInTheDocument()
  })
})
