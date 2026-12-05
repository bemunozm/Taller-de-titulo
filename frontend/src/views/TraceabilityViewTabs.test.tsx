import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/renderWithProviders'
import TraceabilityView from './TraceabilityView'

const detectionsApi = vi.hoisted(() => ({
  listAccessAttempts: vi.fn(async () => []),
  listAnomalies: vi.fn(async () => ({ items: [], total: 0 })),
}))
vi.mock('@/api/DetectionsAPI', () => detectionsApi)

// Cada pestaña tiene su propia suite: aquí solo se comprueba cuál se monta.
vi.mock('@/components/traceability/TraceabilityTable', () => ({ default: () => <p>Tabla de accesos</p> }))
vi.mock('@/components/traceability/AnomalyTable', () => ({ default: () => <p>Tabla de anomalías</p> }))
vi.mock('@/components/traceability/PedestrianPassageTable', () => ({
  PedestrianPassageTable: () => <p>Tabla de personas</p>,
}))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('TraceabilityView: pestañas', () => {
  it('por defecto abre Accesos', () => {
    renderWithProviders(<TraceabilityView />, { route: '/traceability' })

    expect(screen.getByText('Tabla de accesos')).toBeInTheDocument()
    expect(screen.queryByText('Tabla de personas')).not.toBeInTheDocument()
  })

  it('?tab=people abre Personas (así vuelve el detalle de un paso a su lista)', async () => {
    renderWithProviders(<TraceabilityView />, { route: '/traceability?tab=people' })

    expect(await screen.findByText('Tabla de personas')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Personas' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('?tab=anomalies sigue abriendo Anomalías', () => {
    renderWithProviders(<TraceabilityView />, { route: '/traceability?tab=anomalies' })

    expect(screen.getByText('Tabla de anomalías')).toBeInTheDocument()
  })

  it('un ?tab desconocido cae en Accesos', () => {
    renderWithProviders(<TraceabilityView />, { route: '/traceability?tab=otra' })

    expect(screen.getByText('Tabla de accesos')).toBeInTheDocument()
  })

  it('se puede pasar de una pestaña a otra', async () => {
    const user = userEvent.setup()
    renderWithProviders(<TraceabilityView />, { route: '/traceability' })

    await user.click(screen.getByRole('button', { name: 'Personas' }))
    expect(await screen.findByText('Tabla de personas')).toBeInTheDocument()
    expect(screen.queryByText('Tabla de accesos')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Anomalías de Seguridad (IA)' }))
    expect(screen.getByText('Tabla de anomalías')).toBeInTheDocument()
  })
})
