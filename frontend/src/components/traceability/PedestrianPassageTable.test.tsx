import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  PedestrianPassageFilters,
  PedestrianPassageListItem,
  PedestrianPassagePage,
  PedestrianPassageStats,
  PedestrianPassageStatsQuery,
} from '@/api/PedestrianPassagesAPI'
import { ApiError } from '@/helpers/httpErrors'
import { PEDESTRIAN_PAGE_SIZE, localDayRange } from '@/helpers/pedestrianPassage'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PedestrianPassageTable } from './PedestrianPassageTable'

const passagesApi = vi.hoisted(() => ({
  listPedestrianPassages: vi.fn<(filters?: PedestrianPassageFilters) => Promise<PedestrianPassagePage>>(),
  getPedestrianPassageStats: vi.fn<(query: PedestrianPassageStatsQuery) => Promise<PedestrianPassageStats>>(),
}))
vi.mock('@/api/PedestrianPassagesAPI', () => passagesApi)

const cameraApi = vi.hoisted(() => ({ listCameras: vi.fn() }))
vi.mock('@/api/CameraAPI', () => cameraApi)

const mediaApi = vi.hoisted(() => ({ fetchImageBlob: vi.fn<(path: string) => Promise<Blob>>() }))
vi.mock('@/api/MediaAPI', () => mediaApi)

const CAMERAS = [
  { id: 'cam-acceso', name: 'Acceso HD', location: 'Norte' },
  { id: 'cam-peatonal', name: 'Puerta peatonal', location: 'Sur' },
]

function item(overrides: Partial<PedestrianPassageListItem> = {}): PedestrianPassageListItem {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    cameraId: 'cam-acceso',
    cameraName: 'Acceso HD',
    direction: 'entry',
    crossedAt: '2026-12-04T23:40:00.000Z',
    hasSnapshot: true,
    ...overrides,
  }
}

function page(items: PedestrianPassageListItem[], total = items.length): PedestrianPassagePage {
  return { items, total }
}

/** Los selects también tienen opciones "Entró"/"Salió" y nombres de cámara: los textos de las filas se buscan dentro de la tabla. */
async function findTableText(text: string): Promise<HTMLElement> {
  return within(await screen.findByRole('table')).findByText(text)
}

async function waitForCameraOptions(): Promise<void> {
  await screen.findByRole('option', { name: 'Puerta peatonal' })
}

function lastListCall(): PedestrianPassageFilters | undefined {
  return passagesApi.listPedestrianPassages.mock.calls.at(-1)?.[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  cameraApi.listCameras.mockResolvedValue(CAMERAS)
  passagesApi.getPedestrianPassageStats.mockResolvedValue({ entries: 12, exits: 7 })
})

describe('PedestrianPassageTable', () => {
  it('el listado no descarga fotos aunque las filas tengan hasSnapshot', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(
      page([item(), item({ id: '22222222-2222-4222-8222-222222222222', direction: 'exit' })]),
    )
    renderWithProviders(<PedestrianPassageTable />)

    await findTableText('Salió')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('lista los pasos con hora, cámara y dirección en texto además del color', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(
      page([item(), item({ id: '22222222-2222-4222-8222-222222222222', direction: 'exit', cameraName: 'Puerta peatonal' })]),
    )
    renderWithProviders(<PedestrianPassageTable />)

    await findTableText('Salió')
    const rows = screen.getAllByRole('row')
    // Encabezado + 2 filas.
    expect(rows).toHaveLength(3)
    expect(within(rows[1]).getByText('Acceso HD')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Entró')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Puerta peatonal')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Salió')).toBeInTheDocument()
  })

  it('cada fila lleva al detalle del paso', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()]))
    renderWithProviders(<PedestrianPassageTable />)

    await findTableText('Entró')
    const links = screen.getAllByRole('link', { name: /Ver detalle del paso/ })
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) {
      expect(link).toHaveAttribute('href', '/traceability/people/11111111-1111-4111-8111-111111111111')
    }
  })

  it('muestra "cargando" mientras llega el listado', async () => {
    passagesApi.listPedestrianPassages.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<PedestrianPassageTable />)

    expect(await screen.findByText('Cargando registro de personas...')).toBeInTheDocument()
  })

  it('vacío sin filtros: explica cómo activar el registro dibujando la línea en la cámara', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([]))
    renderWithProviders(<PedestrianPassageTable />)

    expect(await screen.findByText('Aún no hay personas registradas')).toBeInTheDocument()
    expect(screen.getByText(/dibuja una línea de paso sobre la puerta/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Configuración · Cámaras' })).toHaveAttribute('href', '/settings/cameras')
  })

  it('vacío con filtros: dice que nada coincide (no repite la guía de activación)', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([]))
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)
    await screen.findByText('Aún no hay personas registradas')

    await user.selectOptions(screen.getByLabelText('Dirección'), 'exit')

    expect(await screen.findByText('Ningún registro coincide con los filtros')).toBeInTheDocument()
    expect(screen.queryByText('Aún no hay personas registradas')).not.toBeInTheDocument()
  })

  it('error: lo muestra (no como "sin registros") y permite reintentar', async () => {
    passagesApi.listPedestrianPassages.mockRejectedValueOnce(
      new ApiError('No tienes permiso para ver el registro de personas', 403),
    )
    passagesApi.listPedestrianPassages.mockResolvedValueOnce(page([item()]))
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)

    const alert = await screen.findByText('No tienes permiso para ver el registro de personas')
    expect(alert).toBeInTheDocument()
    expect(screen.queryByText('Aún no hay personas registradas')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await findTableText('Entró')).toBeInTheDocument()
  })

  it('filtra por cámara y dirección en el servidor y vuelve a la primera página', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()], 45))
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)
    await findTableText('Entró')
    await waitForCameraOptions()

    await user.click(screen.getByRole('button', { name: /Siguiente/ }))
    await waitFor(() => expect(lastListCall()).toMatchObject({ offset: PEDESTRIAN_PAGE_SIZE }))

    await user.selectOptions(screen.getByLabelText('Cámara'), 'cam-peatonal')
    await waitFor(() => expect(lastListCall()).toMatchObject({ cameraId: 'cam-peatonal', offset: 0 }))

    await user.selectOptions(screen.getByLabelText('Dirección'), 'exit')
    await waitFor(() => expect(lastListCall()).toMatchObject({ cameraId: 'cam-peatonal', direction: 'exit', offset: 0 }))
  })

  it('filtra por rango de fechas (día local, de inicio a fin) y puede limpiarlos', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()]))
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)
    await findTableText('Entró')

    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-03' } })

    await waitFor(() =>
      expect(lastListCall()).toMatchObject({
        from: new Date(2026, 11, 1, 0, 0, 0, 0).toISOString(),
        to: new Date(2026, 11, 3, 23, 59, 59, 999).toISOString(),
      }),
    )

    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }))

    await waitFor(() => expect(lastListCall()?.from).toBeUndefined())
    expect(screen.getByLabelText('Desde')).toHaveValue('')
  })

  it('un "Desde" posterior a "Hasta" avisa y no consulta con un rango imposible', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()]))
    renderWithProviders(<PedestrianPassageTable />)
    await findTableText('Entró')

    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-05' } })

    expect(await screen.findByRole('alert')).toHaveTextContent(/posterior a «Hasta»/)
    // La consulta con solo "Hasta" ocurrió; la del rango invertido no.
    const invertedCalls = passagesApi.listPedestrianPassages.mock.calls.filter(
      ([filters]) => filters?.from !== undefined && filters?.to !== undefined,
    )
    expect(invertedCalls).toHaveLength(0)
  })

  it('pagina con el tope por página: rango mostrado, anterior/siguiente y límites', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()], 45))
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)

    expect(await screen.findByText('Página 1 de 3')).toBeInTheDocument()
    expect(lastListCall()).toMatchObject({ limit: PEDESTRIAN_PAGE_SIZE, offset: 0 })
    expect(screen.getByRole('button', { name: /Anterior/ })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /Siguiente/ }))
    expect(await screen.findByText('Página 2 de 3')).toBeInTheDocument()
    expect(lastListCall()).toMatchObject({ offset: PEDESTRIAN_PAGE_SIZE })

    await user.click(screen.getByRole('button', { name: /Siguiente/ }))
    expect(await screen.findByText('Página 3 de 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Siguiente/ })).toBeDisabled()
  })

  it('sin registros no muestra la paginación', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([]))
    renderWithProviders(<PedestrianPassageTable />)

    await screen.findByText('Aún no hay personas registradas')
    expect(screen.queryByRole('navigation', { name: 'Paginación del registro de personas' })).not.toBeInTheDocument()
  })
})

describe('PedestrianPassageTable: contadores de hoy', () => {
  it('muestran entradas y salidas, pidiendo el día local del navegador en ISO', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()]))
    renderWithProviders(<PedestrianPassageTable />)

    const entries = await screen.findByRole('region', { name: 'Entradas de hoy' })
    const exits = screen.getByRole('region', { name: 'Salidas de hoy' })
    await waitFor(() => expect(entries).toHaveTextContent('12'))
    expect(exits).toHaveTextContent('7')
    expect(entries).toHaveTextContent('Hoy, en todas las cámaras')

    const query = passagesApi.getPedestrianPassageStats.mock.calls[0][0]
    const expected = localDayRange()
    expect(query.from).toBe(expected.from)
    expect(query.to).toBe(expected.to)
    expect(query.cameraId).toBeUndefined()
  })

  it('siguen el filtro de cámara', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()]))
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)
    await findTableText('Entró')
    await waitForCameraOptions()

    await user.selectOptions(screen.getByLabelText('Cámara'), 'cam-peatonal')

    await waitFor(() =>
      expect(passagesApi.getPedestrianPassageStats.mock.calls.at(-1)?.[0]).toMatchObject({ cameraId: 'cam-peatonal' }),
    )
    expect(screen.getByRole('region', { name: 'Entradas de hoy' })).toHaveTextContent('Hoy, Puerta peatonal')
  })

  it('si fallan, lo dicen y no muestran un cero que parezca real; el listado sigue funcionando', async () => {
    passagesApi.listPedestrianPassages.mockResolvedValue(page([item()]))
    passagesApi.getPedestrianPassageStats.mockRejectedValueOnce(new ApiError('Contadores caídos', 500))
    passagesApi.getPedestrianPassageStats.mockResolvedValueOnce({ entries: 3, exits: 1 })
    const user = userEvent.setup()
    renderWithProviders(<PedestrianPassageTable />)

    expect(await screen.findByText('No se pudieron cargar los contadores del día.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Entradas de hoy' })).toHaveTextContent('–')
    expect(await findTableText('Entró')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(screen.getByRole('region', { name: 'Entradas de hoy' })).toHaveTextContent('3'))
  })
})
