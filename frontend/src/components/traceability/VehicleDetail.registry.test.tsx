import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { axiosError, IMAGE_ROUTE, makeAttempt, routeGet, type Route } from '@/test/traceFixtures'
import { VehicleDetail } from './VehicleDetail'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const permissions = vi.hoisted(() => ({ granted: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissions.granted.includes(permission),
    isSuperAdmin: false,
  }),
}))

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const ID = 'a41f09c2-7be3-4d1a-9a10-000000000001'
const VEHICLE_ID = '33333333-3333-4333-8333-333333333333'

const REGISTERED = {
  id: VEHICLE_ID,
  plate: 'KJTR42',
  accessLevel: 'residente',
  active: true,
  createdAt: '2026-03-12T15:00:00.000Z',
  updatedAt: '2026-03-12T15:00:00.000Z',
}

function serve(plateRoute: Route['1'] | null) {
  const routes: Route[] = [[`/detections/plates/attempts/${ID}`, () => makeAttempt()], IMAGE_ROUTE]
  if (plateRoute) routes.push([/^\/vehicles\/plate\//, plateRoute])
  http.get.mockImplementation(routeGet(routes))
}

const vehiclePlateCalls = () => http.get.mock.calls.filter(([url]) => String(url).startsWith('/vehicles/plate/'))

beforeEach(() => {
  vi.clearAllMocks()
  permissions.granted = []
})

describe('VehicleDetail: conexión con Vehículos', () => {
  it('patente registrada: "Ver el vehículo" lleva a su detalle', async () => {
    permissions.granted = ['vehicles.read']
    serve(() => REGISTERED)
    renderWithProviders(<VehicleDetail id={ID} onClose={vi.fn()} />)

    const link = await screen.findByRole('link', { name: 'Ver el vehículo' })
    expect(link).toHaveAttribute('href', `/vehicles?vehicle=${VEHICLE_ID}`)
    expect(http.get).toHaveBeenCalledWith('/vehicles/plate/KJTR42')
    expect(screen.queryByRole('link', { name: 'Registrar esta patente' })).not.toBeInTheDocument()
  })

  it('patente desconocida y con permiso para registrar: "Registrar esta patente" abre el formulario con la patente escrita', async () => {
    permissions.granted = ['vehicles.read', 'vehicles.create']
    serve(() => axiosError(404, 'Vehículo no encontrado'))
    renderWithProviders(<VehicleDetail id={ID} onClose={vi.fn()} />)

    const link = await screen.findByRole('link', { name: 'Registrar esta patente' })
    expect(link).toHaveAttribute('href', '/vehicles?new=1&plate=KJTR42')
    expect(screen.queryByRole('link', { name: 'Ver el vehículo' })).not.toBeInTheDocument()
  })

  it('patente desconocida y sin permiso para registrar: no ofrece nada', async () => {
    permissions.granted = ['vehicles.read']
    serve(() => axiosError(404, 'Vehículo no encontrado'))
    renderWithProviders(<VehicleDetail id={ID} onClose={vi.fn()} />)

    await screen.findByRole('heading', { name: 'Entró a las 18:04' })
    await waitFor(() => expect(vehiclePlateCalls()).toHaveLength(1))
    expect(screen.queryByRole('link', { name: /vehículo|patente/i })).not.toBeInTheDocument()
  })

  it('sin permiso para ver vehículos no consulta ni muestra el enlace', async () => {
    serve(() => REGISTERED)
    renderWithProviders(<VehicleDetail id={ID} onClose={vi.fn()} />)

    await screen.findByRole('heading', { name: 'Entró a las 18:04' })
    expect(vehiclePlateCalls()).toHaveLength(0)
    expect(screen.queryByRole('link', { name: 'Ver el vehículo' })).not.toBeInTheDocument()
  })

  it('si la consulta falla (500) el detalle del paso sigue entero y sin enlace', async () => {
    permissions.granted = ['vehicles.read', 'vehicles.create']
    serve(() => axiosError(500, 'Error interno'))
    renderWithProviders(<VehicleDetail id={ID} onClose={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: 'Entró a las 18:04' })).toBeInTheDocument()
    await waitFor(() => expect(vehiclePlateCalls()).toHaveLength(1))
    expect(screen.queryByRole('link', { name: 'Registrar esta patente' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Ver el vehículo' })).not.toBeInTheDocument()
  })
})
