import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Visit } from '@/types/index'
import { renderWithProviders } from '@/test/renderWithProviders'
import { QuickActionsPanel } from './QuickActionsPanel'

const VISIT_ID = '11111111-1111-4111-8111-111111111111'

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  return {
    id: VISIT_ID,
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'María González',
    usedCount: 0,
    maxUses: 1,
    qrCode: 'qr-1',
    validFrom: new Date('2026-10-09T12:00:00Z'),
    validUntil: new Date('2026-10-09T20:00:00Z'),
    createdAt: new Date('2026-10-08T11:00:00Z'),
    updatedAt: new Date('2026-10-08T11:00:00Z'),
    ...overrides,
  }
}

describe('QuickActionsPanel', () => {
  it('"Nueva Visita" abre el formulario de verdad (/visits?new=1)', () => {
    renderWithProviders(<QuickActionsPanel activeVisits={[]} myVehicles={[]} />)

    expect(screen.getByRole('link', { name: /Nueva Visita/ })).toHaveAttribute('href', '/visits?new=1')
  })

  it('"Ver Código QR" abre el pase de la visita (/visits?visit=<id>), no una ruta inexistente', () => {
    renderWithProviders(<QuickActionsPanel activeVisits={[makeVisit()]} myVehicles={[]} />)

    expect(screen.getByRole('link', { name: /Ver Código QR/ })).toHaveAttribute('href', `/visits?visit=${VISIT_ID}`)
  })

  it('sin visita con código muestra la acción deshabilitada', () => {
    renderWithProviders(<QuickActionsPanel activeVisits={[makeVisit({ qrCode: null })]} myVehicles={[]} />)

    expect(screen.queryByRole('link', { name: /Ver Código QR/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Sin QR activo/ })).toBeDisabled()
  })

  it('los enlaces no llevan un botón anidado', () => {
    renderWithProviders(<QuickActionsPanel activeVisits={[makeVisit()]} myVehicles={[]} />)

    for (const link of screen.getAllByRole('link')) {
      expect(link.querySelector('button')).toBeNull()
    }
  })
})
