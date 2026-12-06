import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeDetail, makePassages, makeStats, makeVehicle, VEHICLE_ID } from '@/test/vehicleFixtures'
import type { VehicleRoleKey } from '@/test/vehicleRoles'
import type {
  CreateVehiclePayload,
  ListVehiclesParams,
  UpdateVehiclePayload,
  Vehicle,
  VehicleDetail,
  VehicleList,
  VehiclePassages,
  VehicleStats,
} from '@/types/index'
import { VehiclesView } from './VehiclesView'

const vehicleApi = vi.hoisted(() => ({
  listVehicles: vi.fn<(params?: ListVehiclesParams) => Promise<VehicleList>>(),
  getVehicleStats: vi.fn<() => Promise<VehicleStats>>(),
  getVehicle: vi.fn<(id: string) => Promise<VehicleDetail>>(),
  getVehicleByPlate: vi.fn<(plate: string) => Promise<VehicleDetail>>(),
  getVehiclePassages: vi.fn<(id: string, limit?: number) => Promise<VehiclePassages>>(),
  createVehicle: vi.fn<(payload: CreateVehiclePayload) => Promise<Vehicle>>(),
  updateVehicle: vi.fn<(variables: { id: string; formData: UpdateVehiclePayload }) => Promise<Vehicle>>(),
  deleteVehicle: vi.fn<(id: string) => Promise<void>>(),
}))
vi.mock('@/api/VehicleAPI', () => vehicleApi)

// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), request: vi.fn() } }))

const userApi = vi.hoisted(() => ({ getUserOptions: vi.fn(async () => []) }))
vi.mock('@/api/UserAPI', () => userApi)

const roleState = vi.hoisted(() => ({ role: 'admin' as VehicleRoleKey }))
vi.mock('@/hooks/usePermissions', async () => {
  const { permissionsFor } = await import('@/test/vehicleRoles')
  return { usePermissions: () => permissionsFor(roleState.role) }
})

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ID_A = VEHICLE_ID
const ID_B = '44444444-4444-4444-8444-444444444444'
const COROLLA = makeVehicle()
const SWIFT = makeVehicle({
  id: ID_B,
  plate: 'PLHS90',
  brand: 'Suzuki',
  model: 'Swift',
  color: 'Rojo',
  year: null,
  accessLevel: 'visitante',
  owner: null,
  ownerId: null,
  household: null,
  hasActiveVisit: true,
})

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="url">{location.search}</div>
}

function renderView(search = '', role: VehicleRoleKey = 'admin') {
  roleState.role = role
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/vehicles" element={<VehiclesView />} />
      </Routes>
      <LocationProbe />
    </>,
    { route: `/vehicles${search}` },
  )
}

const currentSearch = () => screen.getByTestId('url').textContent ?? ''

/**
 * El panel del vehículo. Un enlace directo muestra primero el esqueleto del detalle (que comparte el nombre
 * accesible), así que se espera al título del vehículo, que solo está en el panel ya cargado.
 */
async function findPanel(title = 'Toyota Corolla') {
  await screen.findByRole('heading', { name: title })
  return within(screen.getByRole('complementary', { name: 'Detalle del vehículo' }))
}
const lastListParams = () => vehicleApi.listVehicles.mock.calls.at(-1)?.[0]

beforeEach(() => {
  vi.clearAllMocks()
  roleState.role = 'admin'
  mediaState.isDesktop = true
  vehicleApi.listVehicles.mockResolvedValue({ items: [COROLLA, SWIFT], total: 48 })
  vehicleApi.getVehicleStats.mockResolvedValue(makeStats())
  vehicleApi.getVehicle.mockImplementation(async (id) => makeDetail({ id }))
  vehicleApi.getVehiclePassages.mockResolvedValue(makePassages())
  vehicleApi.getVehicleByPlate.mockRejectedValue(new ApiError('no', 404))
  vehicleApi.updateVehicle.mockResolvedValue(COROLLA)
  vehicleApi.deleteVehicle.mockResolvedValue(undefined)
})

describe('VehiclesView: administración', () => {
  it('lista con título, buscador, pestañas con totales, inactivos y orden', async () => {
    renderView()

    expect(screen.getByRole('heading', { level: 1, name: 'Vehículos' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Toyota Corolla/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Suzuki Swift/ })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Buscar patente, marca o propietario' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Todos, 48' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Residentes, 38' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Visitas, 6' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Servicio, 4' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Inactivos/ })).toHaveTextContent('3')
    expect(screen.getByRole('combobox', { name: 'Ordenar vehículos' })).toHaveValue('activity')
    expect(screen.getByText('Mostrando 2 de 48')).toBeInTheDocument()
  })

  it('pide la primera página al servidor, sin parámetros vacíos', async () => {
    renderView()

    await screen.findByRole('link', { name: /Toyota Corolla/ })

    expect(vehicleApi.listVehicles).toHaveBeenCalledWith({ sort: 'activity', limit: 20, offset: 0 })
  })

  it('"Ver más" pide la siguiente página y suma las filas', async () => {
    const third = makeVehicle({ id: '55555555-5555-4555-8555-555555555555', plate: 'GHRT55', brand: 'Kia', model: 'Sportage' })
    vehicleApi.listVehicles.mockImplementation(async (params) =>
      params?.offset ? { items: [third], total: 3 } : { items: [COROLLA, SWIFT], total: 3 },
    )
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Ver más' }))

    expect(await screen.findByRole('link', { name: /Kia Sportage/ })).toBeInTheDocument()
    expect(vehicleApi.listVehicles).toHaveBeenLastCalledWith({ sort: 'activity', limit: 20, offset: 2 })
    expect(screen.getByText('Mostrando 3 de 3')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })

  it('buscar espera a que se deje de escribir y viaja recortado', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('link', { name: /Toyota Corolla/ })

    await user.type(screen.getByRole('searchbox'), '  kjtr ')

    await waitFor(() => expect(lastListParams()).toEqual({ sort: 'activity', search: 'kjtr', limit: 20, offset: 0 }))
    // Una llamada por texto final, no por cada tecla.
    const withSearch = vehicleApi.listVehicles.mock.calls.filter(([params]) => params?.search !== undefined)
    expect(withSearch).toHaveLength(1)
  })

  it('las pestañas, los inactivos y el orden viven en la URL y viajan al servidor', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('button', { name: 'Visitas, 6' })

    await user.click(screen.getByRole('button', { name: 'Visitas, 6' }))
    await waitFor(() => expect(lastListParams()).toMatchObject({ group: 'visits' }))
    expect(currentSearch()).toBe('?group=visits')
    expect(screen.getByText('Visita vigente hoy')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Inactivos/ }))
    await waitFor(() => expect(lastListParams()).toMatchObject({ group: 'visits', active: false }))
    expect(currentSearch()).toContain('inactive=1')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Ordenar vehículos' }), 'plate')
    await waitFor(() => expect(lastListParams()).toMatchObject({ sort: 'plate' }))
    expect(currentSearch()).toContain('sort=plate')

    await user.click(screen.getByRole('button', { name: 'Todos, 48' }))
    await waitFor(() => expect(lastListParams()?.group).toBeUndefined())
  })

  it('abre ya filtrada si la URL trae filtros, y descarta los valores inválidos', async () => {
    renderView('?group=service&inactive=1&sort=recent')
    await screen.findByRole('link', { name: /Toyota Corolla/ })
    expect(vehicleApi.listVehicles).toHaveBeenCalledWith({ sort: 'recent', group: 'service', active: false, limit: 20, offset: 0 })
  })

  it('un grupo inválido en la URL no llega al servidor (daría 400)', async () => {
    renderView('?group=todos&sort=edad')
    await screen.findByRole('link', { name: /Toyota Corolla/ })
    expect(vehicleApi.listVehicles).toHaveBeenCalledWith({ sort: 'activity', limit: 20, offset: 0 })
  })

  it('registrar abre el formulario y lo deja en la URL', async () => {
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Registrar vehículo' }))

    expect(await screen.findByRole('heading', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(currentSearch()).toBe('?new=1')
  })

  it('al guardar un vehículo nuevo lo abre en el panel', async () => {
    vehicleApi.createVehicle.mockResolvedValue(makeVehicle({ id: ID_B, plate: 'ABCD12' }))
    const user = userEvent.setup()
    renderView('?new=1&plate=abcd12')

    const sheet = await screen.findByRole('dialog')
    // Con la patente que viene de la URL el acceso no está preelegido: hay que elegirlo.
    await user.click(within(sheet).getByRole('button', { name: 'Residente' }))
    await user.click(within(sheet).getByRole('button', { name: 'Registrar vehículo' }))

    await waitFor(() => expect(currentSearch()).toBe(`?vehicle=${ID_B}`))
    expect(await screen.findByRole('complementary', { name: 'Detalle del vehículo' })).toBeInTheDocument()
  })
})

describe('VehiclesView: el detalle (?vehicle=)', () => {
  it('sin vehículo elegido el panel es un lugar vacío; al tocar una fila se abre con su patente', async () => {
    const user = userEvent.setup()
    renderView()

    expect(await screen.findByText('Elige un vehículo para ver su detalle.')).toBeInTheDocument()
    await user.click(await screen.findByRole('link', { name: /Toyota Corolla/ }))

    const panel = await findPanel()
    expect(panel.getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    expect(currentSearch()).toBe(`?vehicle=${ID_A}`)
    expect(screen.getByRole('link', { name: /Toyota Corolla/ })).toHaveAttribute('aria-current', 'true')
  })

  it('un enlace directo abre el panel y pide el detalle completo', async () => {
    renderView(`?vehicle=${ID_A}`)

    const panel = await findPanel()
    expect(panel.getByText('El portón abre solo')).toBeInTheDocument()
    await waitFor(() => expect(vehicleApi.getVehicle).toHaveBeenCalledWith(ID_A))
  })

  it('un vehículo que no está en la lista cargada se abre por su id', async () => {
    vehicleApi.getVehicle.mockResolvedValue(
      makeDetail({ id: ID_B, plate: 'ZZTT99', accessLevel: 'visitante', owner: null, activeVisit: { id: 'v-1', visitorName: 'María González', validUntil: new Date(Date.now() + 3_600_000).toISOString() } }),
    )
    vehicleApi.listVehicles.mockResolvedValue({ items: [COROLLA], total: 1 })
    renderView(`?vehicle=${ID_B}`)

    const panel = await findPanel()
    expect(await panel.findByRole('img', { name: 'Patente ZZTT99' })).toBeInTheDocument()
    expect(await panel.findByRole('link', { name: /María González/ })).toHaveAttribute('href', '/visits?visit=v-1')
  })

  it('cerrar el detalle quita el parámetro y devuelve el foco a la fila', async () => {
    const user = userEvent.setup()
    renderView(`?vehicle=${ID_A}`)

    await findPanel()
    await screen.findByRole('link', { name: /Toyota Corolla/ })
    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(currentSearch()).toBe(''))
    expect(screen.queryByRole('complementary', { name: 'Detalle del vehículo' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('link', { name: /Toyota Corolla/ })).toHaveFocus())
  })

  it('si el detalle se abrió desde la lista, cerrar vuelve atrás en el historial', async () => {
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('link', { name: /Toyota Corolla/ }))
    await user.click(await screen.findByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('un vehículo que no existe o no es de la casa: "No encontramos ese vehículo" con "Ver todos"', async () => {
    vehicleApi.getVehicle.mockRejectedValue(new ApiError('Not found', 404))
    const user = userEvent.setup()
    renderView(`?vehicle=${ID_B}`)

    expect(await screen.findByText('No encontramos ese vehículo')).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'Detalle del vehículo' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))

    await waitFor(() => expect(currentSearch()).toBe(''))
    expect(await screen.findByRole('link', { name: /Toyota Corolla/ })).toBeInTheDocument()
  })

  it('un id que no es UUID (400) se trata igual: no se reintenta', async () => {
    vehicleApi.getVehicle.mockRejectedValue(new ApiError('Validation failed (uuid is expected)', 400))
    renderView('?vehicle=hola')

    expect(await screen.findByText('No encontramos ese vehículo')).toBeInTheDocument()
    expect(vehicleApi.getVehicle).toHaveBeenCalledTimes(1)
  })

  it('una falla de red en el detalle se puede reintentar', async () => {
    vehicleApi.listVehicles.mockResolvedValue({ items: [COROLLA], total: 1 })
    vehicleApi.getVehicle.mockRejectedValue(new ApiError('red', null))
    renderView(`?vehicle=${ID_B}`)

    // Una falla de red se reintenta una vez (con su espera) antes de rendirse.
    expect(await screen.findByText('No pudimos cargar el registro', undefined, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })
})

describe('VehiclesView: enlaces por patente (?plate=)', () => {
  it('abre el vehículo que tiene esa patente y limpia el parámetro', async () => {
    vehicleApi.getVehicleByPlate.mockResolvedValue(makeDetail({ id: ID_B }))
    renderView('?plate=pl-hs 90')

    await waitFor(() => expect(vehicleApi.getVehicleByPlate).toHaveBeenCalledWith('PLHS90'))
    await waitFor(() => expect(currentSearch()).toBe(`?vehicle=${ID_B}`))
  })

  it('si no existe: avisa y limpia el parámetro', async () => {
    renderView('?plate=ZZZZ99')

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos ese vehículo.'))
    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('volver a llegar con la misma patente en la misma pantalla la resuelve otra vez, sin reutilizar datos viejos', async () => {
    vehicleApi.getVehicleByPlate.mockResolvedValueOnce(makeDetail({ id: ID_B }))
    const user = userEvent.setup()
    roleState.role = 'admin'
    renderWithProviders(
      <>
        <Routes>
          <Route path="/vehicles" element={<VehiclesView />} />
        </Routes>
        <LocationProbe />
        <Link to="/vehicles?plate=PLHS90">volver al enlace</Link>
      </>,
      { route: '/vehicles?plate=PLHS90' },
    )
    await waitFor(() => expect(currentSearch()).toBe(`?vehicle=${ID_B}`))

    // Mientras tanto el vehículo se eliminó: el servidor ya no lo encuentra.
    vehicleApi.getVehicleByPlate.mockRejectedValueOnce(new ApiError('no', 404))
    await user.click(screen.getByRole('link', { name: 'volver al enlace' }))

    await waitFor(() => expect(vehicleApi.getVehicleByPlate).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos ese vehículo.'))
    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('con ?new=1 la patente es el borrador del formulario: no se busca', async () => {
    renderView('?new=1&plate=ZZZZ99')

    expect(await screen.findByRole('heading', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).toHaveValue('ZZZZ99')
    expect(vehicleApi.getVehicleByPlate).not.toHaveBeenCalled()
  })
})

describe('VehiclesView: editar (?edit=)', () => {
  it('abre el formulario del vehículo con sus datos', async () => {
    renderView(`?edit=${ID_A}`)

    expect(await screen.findByRole('heading', { name: 'Editar vehículo' })).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).toHaveValue('KJTR42')
  })

  it('desde el panel: Editar lo pone en la URL', async () => {
    const user = userEvent.setup()
    renderView(`?vehicle=${ID_A}`)

    await user.click(await screen.findByRole('button', { name: /Editar/ }))

    expect(await screen.findByRole('heading', { name: 'Editar vehículo' })).toBeInTheDocument()
    expect(currentSearch()).toContain(`edit=${ID_A}`)
  })

  it('un refetch del detalle mientras se edita no reinicia el formulario', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderView(`?edit=${ID_A}`)
    const brand = await screen.findByLabelText('Marca')
    await user.clear(brand)
    await user.type(brand, 'Honda')

    await queryClient.invalidateQueries({ queryKey: ['vehicles'] })

    expect(screen.getByLabelText('Marca')).toHaveValue('Honda')
  })

  it('un ?edit= a un vehículo que no existe avisa y limpia el parámetro', async () => {
    vehicleApi.getVehicle.mockRejectedValue(new ApiError('Not found', 404))
    renderView(`?edit=${ID_B}`)

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos ese vehículo.'))
    await waitFor(() => expect(currentSearch()).toBe(''))
  })
})

describe('VehiclesView: eliminar', () => {
  it('pide confirmar, elimina, suelta ?vehicle= y no dice "no encontramos"', async () => {
    const user = userEvent.setup()
    renderView(`?vehicle=${ID_A}`)

    await user.click(await screen.findByRole('button', { name: /Eliminar/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('¿Eliminar KJ·TR·42?')).toBeInTheDocument()
    expect(within(dialog).getByText(/No se puede deshacer/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(vehicleApi.deleteVehicle).toHaveBeenCalledWith(ID_A))
    await waitFor(() => expect(currentSearch()).toBe(''))
    expect(toastMock.success).toHaveBeenCalledWith('Vehículo eliminado')
    expect(screen.queryByText('No encontramos ese vehículo')).not.toBeInTheDocument()
  })

  it('la fila eliminada se desvanece (solo opacidad) y la lista se refresca después, no antes', async () => {
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('link', { name: /Toyota Corolla/ }))
    await user.click(await screen.findByRole('button', { name: /Eliminar/ }))
    const callsBefore = vehicleApi.listVehicles.mock.calls.length
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(vehicleApi.deleteVehicle).toHaveBeenCalledWith(ID_A))
    const row = document.querySelector(`[data-row-id="${ID_A}"]`)
    expect(row).not.toBeNull()
    expect(row).toHaveClass('opacity-0')
    expect(row).toHaveClass('pointer-events-none')
    expect(row?.className).not.toMatch(/\bh-|\bheight|max-h/)
    expect(vehicleApi.listVehicles.mock.calls.length).toBe(callsBefore)
    await waitFor(() => expect(vehicleApi.listVehicles.mock.calls.length).toBeGreaterThan(callsBefore))
  })

  it('con visitas asociadas (409) explica y ofrece desactivar', async () => {
    vehicleApi.deleteVehicle.mockRejectedValueOnce(new ApiError('tiene visitas', 409))
    const user = userEvent.setup()
    renderView(`?vehicle=${ID_A}`)

    await user.click(await screen.findByRole('button', { name: /Eliminar/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Eliminar' }))

    expect(await screen.findByText('No se puede eliminar')).toBeInTheDocument()
    expect(screen.getByText(/Este vehículo tiene visitas asociadas/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Desactivar' , hidden: false }))

    await waitFor(() => expect(vehicleApi.updateVehicle).toHaveBeenCalledWith({ id: ID_A, formData: { active: false } }))
  })
})

describe('VehiclesView: estados de la página', () => {
  it('cargando: filas con la forma de las reales', () => {
    vehicleApi.listVehicles.mockReturnValue(new Promise(() => undefined))
    renderView()

    expect(screen.getByRole('status')).toHaveTextContent('Cargando vehículos')
  })

  it('vacío para la administración: invita a registrar', async () => {
    vehicleApi.listVehicles.mockResolvedValue({ items: [], total: 0 })
    renderView()

    expect(await screen.findByText('Aún no hay vehículos')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Registrar vehículo/ })).toHaveLength(2)
  })

  it('vacío para quien no puede registrar: no ofrece el botón', async () => {
    vehicleApi.listVehicles.mockResolvedValue({ items: [], total: 0 })
    renderView('', 'seguridad')

    expect(await screen.findByText('Aún no hay vehículos')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Registrar vehículo/ })).not.toBeInTheDocument()
  })

  it('sin resultados de la búsqueda: lo dice con el texto y deja limpiar', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('link', { name: /Toyota Corolla/ })
    vehicleApi.listVehicles.mockResolvedValue({ items: [], total: 0 })

    await user.type(screen.getByRole('searchbox'), 'KJTX')

    expect(await screen.findByText('Ningún vehículo coincide con "KJTX"')).toBeInTheDocument()
    vehicleApi.listVehicles.mockResolvedValue({ items: [COROLLA], total: 1 })
    await user.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(await screen.findByRole('link', { name: /Toyota Corolla/ })).toBeInTheDocument()
  })

  it('un grupo sin vehículos: "No hay vehículos en esta vista" y "Ver todos"', async () => {
    vehicleApi.listVehicles.mockResolvedValue({ items: [], total: 0 })
    renderView('?group=service')

    expect(await screen.findByText('No hay vehículos en esta vista')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver todos' })).toBeInTheDocument()
  })

  it('error al cargar: no se confunde con vacío y se puede reintentar', async () => {
    vehicleApi.listVehicles.mockRejectedValueOnce(new ApiError('boom', 500))
    const user = userEvent.setup()
    renderView()

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los vehículos')
    expect(screen.queryByText('Aún no hay vehículos')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('link', { name: /Toyota Corolla/ })).toBeInTheDocument()
  })
})

describe('VehiclesView: permisos reales', () => {
  it('seguridad (solo vehicles.read): ve todo pero no tiene botón de registrar ni acciones', async () => {
    renderView(`?vehicle=${ID_A}`, 'seguridad')

    const panel = await findPanel()
    expect(screen.queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /Eliminar|Desactivar|Editar/ })).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Todos, 48' })).toBeInTheDocument()
  })

  it('seguridad: ?new=1 no abre el formulario', async () => {
    renderView('?new=1', 'seguridad')

    await screen.findByRole('link', { name: /Toyota Corolla/ })
    expect(screen.queryByRole('heading', { name: 'Registrar vehículo' })).not.toBeInTheDocument()
  })

  it('seguridad: ?edit= no abre el formulario', async () => {
    renderView(`?edit=${ID_A}`, 'seguridad')

    await screen.findByRole('link', { name: /Toyota Corolla/ })
    expect(screen.queryByRole('heading', { name: 'Editar vehículo' })).not.toBeInTheDocument()
  })

  it('portería: registra y edita, pero el panel no ofrece eliminar', async () => {
    renderView(`?vehicle=${ID_A}`, 'conserje')

    const panel = await findPanel()
    expect(screen.getByRole('button', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(panel.getByRole('button', { name: /Editar/ })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /Eliminar/ })).not.toBeInTheDocument()
  })
})

describe('VehiclesView: residente', () => {
  beforeEach(() => {
    vehicleApi.listVehicles.mockResolvedValue({ items: [COROLLA], total: 1 })
  })

  it('"Vehículos de mi casa": sin pestañas, buscador, inactivos ni orden, y con la nota de las visitas', async () => {
    renderView('', 'residente')

    expect(screen.getByRole('heading', { level: 1, name: 'Vehículos de mi casa' })).toBeInTheDocument()
    expect(screen.getByText('Casa 14 · El portón reconoce estas patentes.')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Toyota Corolla/ })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Qué vehículos ver' })).not.toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Ordenar vehículos' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Inactivos/ })).not.toBeInTheDocument()
    expect(screen.getByText(/¿Viene alguien en auto\?/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'crea una visita' })).toHaveAttribute('href', '/visits?new=1')
    expect(vehicleApi.getVehicleStats).not.toHaveBeenCalled()
    expect(screen.getByText('Tú')).toBeInTheDocument()
  })

  it('una URL con filtros no los aplica: el residente no tiene esas pestañas', async () => {
    renderView('?group=visits&inactive=1', 'residente')

    await screen.findByRole('link', { name: /Toyota Corolla/ })
    expect(vehicleApi.listVehicles).toHaveBeenCalledWith({ sort: 'activity', limit: 20, offset: 0 })
  })

  it('puede registrar: el botón y el formulario a su nombre', async () => {
    const user = userEvent.setup()
    renderView('', 'residente')

    await user.click(await screen.findByRole('button', { name: 'Registrar vehículo' }))

    expect(await screen.findByRole('heading', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Propietario' })).not.toBeInTheDocument()
  })

  it('vacío: "No tienes vehículos registrados"', async () => {
    vehicleApi.listVehicles.mockResolvedValue({ items: [], total: 0 })
    renderView('', 'residente')

    expect(await screen.findByText('No tienes vehículos registrados')).toBeInTheDocument()
    expect(screen.getByText('Registra tu patente y el portón te abrirá solo.')).toBeInTheDocument()
  })

  it('un enlace a un vehículo de otra casa: 404, "No encontramos ese vehículo"', async () => {
    vehicleApi.getVehicle.mockRejectedValue(new ApiError('Not found', 404))
    renderView(`?vehicle=${ID_B}`, 'residente')

    expect(await screen.findByText('No encontramos ese vehículo')).toBeInTheDocument()
    expect(screen.getByText('Puede que lo hayan eliminado o que no sea de tu casa.')).toBeInTheDocument()
  })
})

describe('VehiclesView: celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('el detalle es una página completa y "Volver" regresa a la lista', async () => {
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('link', { name: /Toyota Corolla/ }))
    const page = await screen.findByRole('dialog', { name: 'Detalle del vehículo' })
    expect(within(page).getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    await user.click(within(page).getByRole('button', { name: /Volver/ }))

    await waitFor(() => expect(currentSearch()).toBe(''))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('el buscador se abre con el botón de la lupa y filtra', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('link', { name: /Toyota Corolla/ })

    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Buscar vehículo' }))
    await user.type(screen.getByRole('searchbox'), 'kj')

    await waitFor(() => expect(lastListParams()).toMatchObject({ search: 'kj' }))
  })

  it('el botón de registrar es corto y los inactivos van como enlace de texto', async () => {
    renderView()

    expect(await screen.findByRole('button', { name: 'Registrar vehículo' })).toHaveTextContent('Registrar')
    expect(await screen.findByRole('button', { name: 'Ver 3 inactivos' })).toBeInTheDocument()
  })
})
