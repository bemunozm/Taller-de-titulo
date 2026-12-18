import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccessAttempt } from '@/api/DetectionsAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { CAMERAS_ROUTE, IMAGE_ROUTE, makeAttempt, makeCrossing, routeGet } from '@/test/traceFixtures'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'
import { TraceabilityView } from './TraceabilityView'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const permissions = vi.hoisted(() => ({ granted: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissions.granted.includes(permission),
    hasAnyPermission: (...wanted: string[]) => wanted.some((permission) => permissions.granted.includes(permission)),
    isSuperAdmin: false,
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/download')>()),
  saveBlobAsFile: download.saveBlobAsFile,
}))

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function attempt(n: number, minutes: number): AccessAttempt {
  const base = makeAttempt()
  return makeAttempt({
    id: `att-${n}`,
    createdAt: minutesAgo(minutes),
    detection: { ...base.detection, id: `det-${n}`, plate: `AB${1000 + n}`, createdAt: minutesAgo(minutes) },
  })
}

const crossing = (n: number, minutes: number, overrides: Partial<VehicleCrossingItem> = {}) =>
  makeCrossing({ id: `cro-${n}`, crossedAt: minutesAgo(minutes), firstSeenAt: minutesAgo(minutes + 0.1), ...overrides })

const server = { attempts: [] as AccessAttempt[], crossings: [] as VehicleCrossingItem[] }

function paged<T>(all: () => T[]) {
  return (config?: { params?: Record<string, unknown> }) => {
    const params = config?.params ?? {}
    const offset = Number(params.offset ?? 0)
    const limit = Number(params.limit ?? 50)
    const data = all()
    return { items: data.slice(offset, offset + limit), total: data.length }
  }
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}
const urlParams = () => new URL(screen.getByTestId('location').textContent ?? '', 'http://x').searchParams

function renderView(route = '/traceability') {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/traceability" element={<TraceabilityView />} />
      </Routes>
      <LocationProbe />
    </>,
    { route },
  )
}

const callsTo = (url: string) => http.get.mock.calls.filter(([called]) => called === url)

beforeEach(() => {
  vi.clearAllMocks()
  permissions.granted = ['detections.read', 'condominium.view-all']
  server.attempts = [attempt(1, 2), attempt(2, 10)]
  server.crossings = [crossing(1, 5), crossing(2, 20, { direction: 'exit', cameraName: null })]
  http.get.mockImplementation(
    routeGet([
      ['/detections/plates/attempts/stats', () => ({ total: 2, denied: 0, pending: 0 })],
      ['/detections/plates/attempts', paged(() => server.attempts)],
      ['/detections/vehicle-crossings/export', () => ({ items: server.crossings })],
      ['/detections/vehicle-crossings', paged(() => server.crossings)],
      ['/anomalies', () => ({ items: [], total: 0 })],
      CAMERAS_ROUTE,
      IMAGE_ROUTE,
    ]),
  )
})

describe('Trazabilidad: vehículos sin patente leída', () => {
  it('los intercala por hora entre los intentos, sin patente dibujada, con cámara, sentido y hora', async () => {
    renderView()

    const links = await screen.findAllByRole('link')
    expect(links).toHaveLength(4)
    expect(links.map((link) => link.getAttribute('data-row-id'))).toEqual(['att-1', 'crossing-cro-1', 'att-2', 'crossing-cro-2'])

    const row = links[1]
    expect(row).toHaveTextContent('Vehículo sin patente leída')
    expect(row).toHaveTextContent('Portón HD · Entró sin que se leyera la patente')
    expect(row).toHaveTextContent('Entrada')
    expect(row).toHaveTextContent('Sin patente')
    expect(within(row).queryByRole('img', { name: /Patente/ })).not.toBeInTheDocument()
    expect(links[3]).toHaveTextContent('Cámara sin identificar · Salió sin que se leyera la patente')
    expect(links[3]).toHaveTextContent('Salida')
    expect(row.querySelector('time')?.textContent).toMatch(/^\d{2}:\d{2}$/)
  })

  it('pide solo los cruces contados sin patente, con el rango y la cámara de la vista', async () => {
    renderView()
    await screen.findAllByRole('link')

    const params = callsTo('/detections/vehicle-crossings').at(-1)?.[1] as { params: Record<string, unknown> }
    expect(params.params).toMatchObject({ readBy: 'none', counted: true })
    expect(params.params).toHaveProperty('from')
    expect(params.params).toHaveProperty('to')
  })

  it('suma "sin patente leída" a los totales', async () => {
    renderView()
    await screen.findAllByRole('link')

    expect(screen.getByText('sin patente leída').closest('div')).toHaveTextContent('2')
  })

  it('el filtro "Sin patente leída" deja solo esas filas y deja de pedir los intentos', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')
    http.get.mockClear()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Resultado' }), 'Sin patente leída')

    await waitFor(() => expect(urlParams().get('result')).toBe('no-plate'))
    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(2))
    for (const link of screen.getAllByRole('link')) expect(link).toHaveTextContent('Vehículo sin patente leída')
    expect(callsTo('/detections/plates/attempts')).toHaveLength(0)
  })

  it('con otro resultado elegido (p. ej. Denegado) no mezcla vehículos sin patente', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')
    http.get.mockClear()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Resultado' }), 'Denegado')

    await waitFor(() => expect(callsTo('/detections/plates/attempts').length).toBeGreaterThan(0))
    expect(callsTo('/detections/vehicle-crossings')).toHaveLength(0)
    expect(screen.queryByText('Vehículo sin patente leída')).not.toBeInTheDocument()
  })

  it('buscar una patente tampoco los mezcla: no tienen patente', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')
    http.get.mockClear()

    await user.type(screen.getByRole('searchbox', { name: 'Buscar patente' }), 'AB10')

    await waitFor(() => expect(callsTo('/detections/plates/attempts').length).toBeGreaterThan(0))
    expect(callsTo('/detections/vehicle-crossings')).toHaveLength(0)
  })

  it('quien solo ve las patentes de su familia no los consulta ni ve el filtro', async () => {
    permissions.granted = ['detections.read']
    renderView('/traceability?result=no-plate')

    expect(await screen.findAllByRole('link')).toHaveLength(2)
    expect(callsTo('/detections/vehicle-crossings')).toHaveLength(0)
    expect(screen.queryByRole('option', { name: 'Sin patente leída' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Resultado' })).toHaveValue('')
    expect(screen.queryByText('Vehículo sin patente leída')).not.toBeInTheDocument()
  })

  it('si fallan los cruces los intentos siguen a la vista', async () => {
    http.get.mockImplementation(
      routeGet([
        ['/detections/plates/attempts/stats', () => ({ total: 2, denied: 0, pending: 0 })],
        ['/detections/plates/attempts', paged(() => server.attempts)],
        ['/detections/vehicle-crossings/export', () => ({ items: [] })],
        ['/detections/vehicle-crossings', () => new Error('boom')],
        ['/anomalies', () => ({ items: [], total: 0 })],
        CAMERAS_ROUTE,
        IMAGE_ROUTE,
      ]),
    )
    renderView()

    expect(await screen.findAllByRole('link')).toHaveLength(2)
    expect(screen.getByText('Sin conexión', { exact: false })).toBeInTheDocument()
  })

  it('abrir uno muestra su detalle con foto, cámara, fecha y sentido, y se puede cerrar', async () => {
    const user = userEvent.setup()
    renderView()
    const links = await screen.findAllByRole('link')

    await user.click(links[1])

    await waitFor(() => expect(urlParams().get('item')).toBe('crossing-cro-1'))
    const detail = await screen.findByRole('complementary', { name: 'Detalle de un vehículo sin patente leída' })
    expect(within(detail).getByRole('heading', { name: 'Vehículo sin patente leída' })).toBeInTheDocument()
    expect(detail).toHaveTextContent('Portón HD')
    expect(detail).toHaveTextContent('Sentido')
    expect(detail).toHaveTextContent('Entró')
    expect(detail).toHaveTextContent('A la vista')
    await waitFor(() => expect(http.get.mock.calls.some(([url]) => url === '/detections/vehicle-crossings/cro-1/frame')).toBe(true))
    expect(callsTo('/detections/plates/attempts/crossing-cro-1')).toHaveLength(0)

    await user.click(within(detail).getByRole('button', { name: 'Cerrar detalle' }))
    await waitFor(() => expect(urlParams().has('item')).toBe(false))
  })

  it('un enlace a un cruce que ya no está en la lista dice que no lo encuentra', async () => {
    renderView('/traceability?tab=vehicles&item=crossing-no-existe')

    expect(await screen.findByText('No encontramos este registro')).toBeInTheDocument()
  })

  it('un enlace a un cruce fuera de la página cargada muestra "No encontramos este registro", no un estado roto', async () => {
    server.crossings = Array.from({ length: 25 }, (_, index) => crossing(index + 1, 5 + index))
    renderView('/traceability?tab=vehicles&item=crossing-cro-25')

    expect(await screen.findByText('No encontramos este registro')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver a la lista' })).toBeInTheDocument()
    expect(callsTo('/detections/plates/attempts/crossing-cro-25')).toHaveLength(0)
  })

  it('Exportar los incluye en el CSV, mezclados por hora y sin patente', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')

    await user.click(screen.getByRole('button', { name: 'Exportar' }))

    await waitFor(() => expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1))
    const [blob] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    const text = (await blob.text()).replace('﻿', '')
    const lines = text.trim().split('\r\n')
    expect(lines).toHaveLength(5)
    // Usa el endpoint de exportación (mismos filtros, sin paginar), no la lista.
    const exportCall = callsTo('/detections/vehicle-crossings/export').at(-1)?.[1] as { params: Record<string, unknown> }
    expect(exportCall.params).toMatchObject({ readBy: 'none', counted: true })
    expect(exportCall.params).not.toHaveProperty('limit')
    expect(exportCall.params).not.toHaveProperty('offset')
    expect(lines.filter((line) => line.includes('Vehículo sin patente leída'))).toHaveLength(2)
    expect(lines[2]).toContain('Vehículo sin patente leída')
    expect(lines[2]).toContain(',,,Portón HD,Entrada,')
    expect(toastMock.success).toHaveBeenCalledWith('Registros exportados')
  })

  it('con el filtro "Sin patente leída" el CSV trae solo esos', async () => {
    const user = userEvent.setup()
    renderView('/traceability?result=no-plate')
    await screen.findAllByRole('link')
    http.get.mockClear()

    await user.click(screen.getByRole('button', { name: 'Exportar' }))

    await waitFor(() => expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1))
    const [blob] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    const lines = (await blob.text()).replace('﻿', '').trim().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(callsTo('/detections/plates/attempts')).toHaveLength(0)
  })
})
