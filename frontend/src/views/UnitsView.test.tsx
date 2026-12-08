import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import {
  makeAvailableUnit,
  makeUnit,
  makeUnitCounts,
  makeUnitDetail,
  makeUnitPage,
  UNIT_B_ID,
  UNIT_ID,
} from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { ListUnitsParams, UnitDetail, UnitPage } from '@/types/index'
import { UnitsView } from './UnitsView'

const unitApi = vi.hoisted(() => ({
  listUnits: vi.fn<(params?: ListUnitsParams) => Promise<UnitPage>>(),
  getUnitById: vi.fn<(id: string) => Promise<UnitDetail>>(),
  getAvailableUnits: vi.fn(),
  createUnit: vi.fn(),
  createBulkUnits: vi.fn(),
  updateUnit: vi.fn(),
  deleteUnit: vi.fn(),
  restoreUnit: vi.fn(),
}))
vi.mock('@/api/UnitAPI', () => unitApi)
vi.mock('@/api/FamilyAPI', () => ({ listFamilies: vi.fn(async () => ({ items: [], total: 0 })), updateFamily: vi.fn() }))
vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: vi.fn(async () => []) }))
// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

const roleState = vi.hoisted(() => ({ role: 'admin' as HouseholdRoleKey }))
vi.mock('@/hooks/usePermissions', async () => {
  const { householdPermissionsFor } = await import('@/test/householdRoles')
  return { usePermissions: () => householdPermissionsFor(roleState.role) }
})

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const CASA_14 = makeUnit()
const A_201 = makeAvailableUnit()
const CASA_9 = makeUnit({
  id: '33333333-3333-4333-8333-333333333333',
  number: '9',
  identifier: '9',
  active: false,
  currentFamily: null,
  deactivatedAt: '2026-11-03T15:00:00.000Z',
})

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="url">{location.search}</div>
}

const UNKNOWN_ID = '39999999-9999-4999-8999-999999999999'

/** El botón "Atrás" del navegador (o del celular). */
function BackButton() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Atrás del navegador
    </button>
  )
}

/** Cambia la URL desde afuera, como un enlace o el historial. */
function GoTo({ to }: { to: string }) {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(to)}>
      Ir a la URL
    </button>
  )
}

/** "Atrás" del navegador: con una hoja abierta el resto de la página queda inerte, por eso un clic directo. */
const goBack = () => fireEvent.click(screen.getByText('Atrás del navegador'))

function renderView(search = '', role: HouseholdRoleKey = 'admin', goTo = '?q=305') {
  roleState.role = role
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/units" element={<UnitsView />} />
        <Route path="/403" element={<p>Acceso prohibido</p>} />
      </Routes>
      <LocationProbe />
      <BackButton />
      <GoTo to={goTo} />
    </>,
    { route: `/settings/units${search}` },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  unitApi.listUnits.mockResolvedValue(makeUnitPage([CASA_14, A_201, CASA_9]))
  unitApi.getUnitById.mockResolvedValue(makeUnitDetail())
})

describe('UnitsView: lista', () => {
  it('pide la primera página al servidor y dibuja una fila por unidad con quién vive', async () => {
    renderView()

    const list = await screen.findByRole('list', { name: 'Unidades' })
    const rows = within(list).getAllByRole('link')
    expect(rows).toHaveLength(3)
    expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'all', page: 1, limit: 25 })

    expect(within(rows[0]!).getByText('Casa 14')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Familia Rojas Pérez')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('4 personas')).toBeInTheDocument()
    // La etiqueta solo aparece para lo que se sale de lo normal.
    expect(within(rows[0]!).getByText('Conserje digital')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('A-201')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Departamento · Piso 2')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Disponible')).toBeInTheDocument()
    expect(within(rows[1]!).queryByText('Conserje digital')).not.toBeInTheDocument()
    expect(within(rows[2]!).getByText('Desactivada')).toBeInTheDocument()
    expect(within(rows[2]!).getByText('Sin familia')).toBeInTheDocument()
  })

  it('los segmentos y chips traen sus conteos del servidor', async () => {
    renderView()

    await screen.findByRole('list', { name: 'Unidades' })
    const group = screen.getByRole('group', { name: 'Qué unidades ver' })
    expect(within(group).getByRole('button', { name: 'Todas, 64' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(group).getByRole('button', { name: 'Ocupadas, 58' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: 'Disponibles, 5' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Desactivadas/ })).toHaveTextContent('1')
    expect(screen.getByRole('button', { name: /Eliminadas/ })).toHaveTextContent('2')
  })

  it('un chip sin elementos se esconde', async () => {
    unitApi.listUnits.mockResolvedValue(makeUnitPage([CASA_14], { counts: makeUnitCounts({ inactive: 0, deleted: 0 }) }))
    renderView()

    await screen.findByRole('list', { name: 'Unidades' })
    expect(screen.queryByRole('button', { name: /Desactivadas/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Eliminadas/ })).not.toBeInTheDocument()
  })

  it('"Ver más" pide la página siguiente y suma las filas, y el pie dice cuántas se ven', async () => {
    const user = userEvent.setup()
    unitApi.listUnits.mockImplementation(async (params) =>
      params?.page === 2 ? makeUnitPage([A_201], { total: 3, page: 2 }) : makeUnitPage([CASA_14, CASA_9], { total: 3, page: 1 }),
    )
    renderView()

    expect(await screen.findByText('Mostrando 2 de 3')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver más' }))

    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'all', page: 2, limit: 25 }))
    expect(await screen.findByText('Mostrando 3 de 3')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })
})

describe('UnitsView: filtros y búsqueda en el servidor, con la URL como estado', () => {
  it('elegir "Ocupadas" pide status=occupied y lo deja en la URL', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.click(screen.getByRole('button', { name: 'Ocupadas, 58' }))

    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'occupied', page: 1, limit: 25 }))
    expect(screen.getByTestId('url')).toHaveTextContent('?status=occupied')
  })

  it('el chip Eliminadas filtra y vuelve a "todas" al apagarlo', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.click(screen.getByRole('button', { name: /Eliminadas/ }))
    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'deleted', page: 1, limit: 25 }))
    expect(screen.getByRole('button', { name: /Eliminadas/ })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: /Eliminadas/ }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^$/))
  })

  it('arranca con el estado de la URL', async () => {
    renderView('?status=inactive')

    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'inactive', page: 1, limit: 25 }))
  })

  it('la búsqueda se manda al servidor (con debounce) y queda en ?q=', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.type(screen.getByRole('searchbox', { name: 'Buscar por número, bloque o familia' }), 'rojas')

    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'all', search: 'rojas', page: 1, limit: 25 }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('?q=rojas'))
    // Una tecla no es una consulta: nunca se pidió "r" ni "ro" sueltas con las 5 letras ya escritas.
    expect(unitApi.listUnits).not.toHaveBeenCalledWith({ status: 'all', search: 'r', page: 1, limit: 25 })
  })
})

describe('UnitsView: estados de la página', () => {
  it('cargando: esqueleto', () => {
    unitApi.listUnits.mockReturnValue(new Promise(() => undefined))
    renderView()

    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Cargando unidades')).toBeInTheDocument()
  })

  it('error: no se ve igual que vacío y Reintentar vuelve a pedir', async () => {
    const user = userEvent.setup()
    unitApi.listUnits.mockRejectedValueOnce(new ApiError('boom', 500))
    renderView()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos cargar las unidades')
    expect(screen.queryByText('Aún no hay unidades')).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('list', { name: 'Unidades' })).toBeInTheDocument()
  })

  it('vacío: invita a crear varias', async () => {
    unitApi.listUnits.mockResolvedValue(makeUnitPage([], { counts: makeUnitCounts({ all: 0, occupied: 0, available: 0, inactive: 0, deleted: 0 }) }))
    renderView()

    expect(await screen.findByText('Aún no hay unidades')).toBeInTheDocument()
    expect(screen.getByText('Crea las casas o departamentos del condominio.')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Crear varias/ }).length).toBeGreaterThan(0)
  })

  it('sin resultados: dice qué se buscó y Limpiar vuelve a la lista', async () => {
    const user = userEvent.setup()
    unitApi.listUnits.mockImplementation(async (params) => (params?.search ? makeUnitPage([]) : makeUnitPage([CASA_14])))
    renderView('?q=305')

    expect(await screen.findByText('Ninguna unidad coincide con "305"')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpiar' }))

    expect(await screen.findByRole('list', { name: 'Unidades' })).toBeInTheDocument()
  })

  it('un filtro sin filas lo explica ("No hay unidades desactivadas")', async () => {
    unitApi.listUnits.mockResolvedValue(makeUnitPage([]))
    renderView('?status=inactive')

    expect(await screen.findByText('No hay unidades desactivadas')).toBeInTheDocument()
  })
})

describe('UnitsView: panel de detalle', () => {
  it('?unit= abre el panel con el historial que llega del detalle', async () => {
    renderView(`?unit=${UNIT_ID}`)

    // Mientras llega el detalle se ve un esqueleto con el mismo nombre: se espera al contenido real.
    const history = await screen.findByRole('list', { name: 'Familias que han vivido aquí' })
    expect(within(screen.getByRole('complementary', { name: 'Detalle de la unidad' })).getByRole('heading', { name: 'Casa 14' })).toBeInTheDocument()
    expect(history).toBeInTheDocument()
    expect(unitApi.getUnitById).toHaveBeenCalledWith(UNIT_ID)
    expect(screen.getByRole('link', { name: /Casa 14/ })).toHaveAttribute('aria-current', 'true')
  })

  it('una unidad que no existe muestra "No encontramos esa unidad"', async () => {
    unitApi.getUnitById.mockRejectedValue(new ApiError('Unidad no encontrada', 404))
    renderView('?unit=00000000-0000-4000-8000-000000000000')

    expect(await screen.findByText('No encontramos esa unidad')).toBeInTheDocument()
  })

  it('sin unidad elegida, el panel de PC invita a elegir una', async () => {
    renderView()

    expect(await screen.findByText('Elige una unidad para ver su detalle.')).toBeInTheDocument()
  })

  it('una fila enlaza a su unidad conservando los filtros', async () => {
    renderView('?status=occupied')

    const list = await screen.findByRole('list', { name: 'Unidades' })
    expect(within(list).getAllByRole('link')[0]).toHaveAttribute('href', `/settings/units?status=occupied&unit=${UNIT_ID}`)
  })
})

describe('UnitsView: formularios en la URL', () => {
  it('?new=1 abre la hoja de nueva unidad (con permiso)', async () => {
    renderView('?new=1')

    expect(await screen.findByRole('dialog', { name: 'Nueva unidad' })).toBeInTheDocument()
  })

  it('?edit= abre la hoja de edición con los datos de la unidad', async () => {
    renderView(`?edit=${UNIT_B_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Editar unidad' })
    expect(within(dialog).getByLabelText('Número')).toBeInTheDocument()
  })

  it('?bulk=1 abre "Crear varias"', async () => {
    renderView('?bulk=1')

    expect(await screen.findByRole('dialog', { name: 'Crear varias unidades' })).toBeInTheDocument()
  })

  it('los botones de la cabecera abren sus hojas', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.click(screen.getByRole('button', { name: 'Nueva unidad' }))
    expect(screen.getByTestId('url')).toHaveTextContent('new=1')
    expect(await screen.findByRole('dialog', { name: 'Nueva unidad' })).toBeInTheDocument()
  })
})

describe('UnitsView: permisos', () => {
  it('Conserje ve la lista pero ni "Nueva unidad" ni "Crear varias", y ?new=1 no abre nada', async () => {
    renderView('?new=1', 'conserje')

    await screen.findByRole('list', { name: 'Unidades' })
    expect(screen.queryByRole('button', { name: 'Nueva unidad' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Crear varias unidades' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('el Residente no tiene esta vista de administración: va a /403 sin pedir unidades', async () => {
    renderView('', 'residente')

    expect(await screen.findByText('Acceso prohibido')).toBeInTheDocument()
    expect(unitApi.listUnits).not.toHaveBeenCalled()
  })
})

describe('UnitsView en celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('"Crear varias" tiene su botón con nombre accesible y la búsqueda se abre con un icono', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    expect(screen.getByRole('button', { name: 'Crear varias unidades' })).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Buscar unidad' }))
    expect(screen.getByRole('searchbox', { name: 'Buscar por número, bloque o familia' })).toBeInTheDocument()
  })

  it('el detalle abre como página completa con "Volver"', async () => {
    renderView(`?unit=${UNIT_ID}`)

    expect(await screen.findByRole('heading', { name: 'Casa 14' })).toBeInTheDocument()
    const page = screen.getByRole('dialog')
    expect(within(page).getByRole('button', { name: 'Volver' })).toBeInTheDocument()
  })
})

describe('UnitsView: historial del navegador', () => {
  it('"Nueva unidad" apila una entrada: "Atrás" cierra la hoja en vez de salir de la pantalla', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.click(screen.getByRole('button', { name: 'Nueva unidad' }))
    expect(await screen.findByRole('dialog', { name: 'Nueva unidad' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva unidad' })).not.toBeInTheDocument())
    expect(screen.getByTestId('url')).toHaveTextContent(/^$/)
  })

  it('"Crear varias" también apila: "Atrás" cierra la hoja', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.click(screen.getByRole('button', { name: 'Crear varias unidades' }))
    expect(await screen.findByRole('dialog', { name: 'Crear varias unidades' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Crear varias unidades' })).not.toBeInTheDocument())
  })

  it('"Editar" desde el detalle apila: "Atrás" cierra el formulario y deja el detalle abierto', async () => {
    const user = userEvent.setup()
    renderView(`?unit=${UNIT_ID}`)
    await screen.findByRole('list', { name: 'Familias que han vivido aquí' })

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    expect(await screen.findByRole('dialog', { name: 'Editar unidad' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar unidad' })).not.toBeInTheDocument())
    expect(screen.getByTestId('url')).toHaveTextContent(`?unit=${UNIT_ID}`)
    expect(screen.getByRole('complementary', { name: 'Detalle de la unidad' })).toBeInTheDocument()
  })

  it('los filtros y la búsqueda siguen reemplazando la entrada (no apilan)', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Unidades' })

    await user.click(screen.getByRole('button', { name: 'Ocupadas, 58' }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('?status=occupied'))
    goBack()

    // No hay entrada anterior a la que volver: la URL se queda como estaba.
    expect(screen.getByTestId('url')).toHaveTextContent('?status=occupied')
  })
})

describe('UnitsView: ids inválidos en la URL', () => {
  it.each([
    ['no es un UUID', 'no-es-un-uuid', null],
    ['el servidor responde 400', UNKNOWN_ID, new ApiError('Validation failed (uuid is expected)', 400)],
    ['el servidor responde 403', UNKNOWN_ID, new ApiError('Forbidden', 403)],
    ['el servidor responde 404', UNKNOWN_ID, new ApiError('No encontrada', 404)],
  ])('?unit= cuando %s: "No encontramos esa unidad", con salida, y el parámetro se limpia', async (_case, id, failure) => {
    const user = userEvent.setup()
    if (failure) unitApi.getUnitById.mockRejectedValue(failure)
    renderView(`?unit=${id}`)

    expect(await screen.findByText('No encontramos esa unidad')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^$/))
    if (!failure) expect(unitApi.getUnitById).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Ver todas' }))
    expect(await screen.findByRole('list', { name: 'Unidades' })).toBeInTheDocument()
    expect(screen.queryByText('No encontramos esa unidad')).not.toBeInTheDocument()
  })

  it.each([
    ['no es un UUID', 'no-es-un-uuid', null],
    ['el servidor responde 400', UNKNOWN_ID, new ApiError('Validation failed', 400)],
    ['el servidor responde 403', UNKNOWN_ID, new ApiError('Forbidden', 403)],
  ])('?edit= cuando %s: avisa, no abre el formulario y limpia el parámetro', async (_case, id, failure) => {
    if (failure) unitApi.getUnitById.mockRejectedValue(failure)
    renderView(`?edit=${id}`)

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos esa unidad.'))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^$/))
    expect(screen.queryByRole('dialog', { name: 'Editar unidad' })).not.toBeInTheDocument()
    if (!failure) expect(unitApi.getUnitById).not.toHaveBeenCalled()
  })
})

describe('UnitsView: "Eliminadas" solo con units.delete', () => {
  it('sin el permiso no hay chip aunque el servidor mande el conteo, y ?status=deleted vuelve a "todas"', async () => {
    renderView('?status=deleted', 'conserje')

    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'all', page: 1, limit: 25 }))
    await screen.findByRole('list', { name: 'Unidades' })
    expect(screen.queryByRole('button', { name: /Eliminadas/ })).not.toBeInTheDocument()
    expect(unitApi.listUnits).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'deleted' }))
  })

  it('con el permiso, tolera que el conteo falte o sea 0 (el chip se esconde)', async () => {
    const withoutDeleted = makeUnitCounts()
    delete withoutDeleted.deleted
    unitApi.listUnits.mockResolvedValue(makeUnitPage([CASA_14], { counts: withoutDeleted }))
    renderView()

    await screen.findByRole('list', { name: 'Unidades' })
    expect(screen.queryByRole('button', { name: /Eliminadas/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Desactivadas/ })).toBeInTheDocument()
  })

  it('una unidad eliminada sin "eliminada por" se muestra igual', async () => {
    const deleted = makeUnit({ deletedAt: '2026-11-20T15:00:00.000Z', deletedBy: undefined })
    unitApi.listUnits.mockResolvedValue(makeUnitPage([deleted]))
    unitApi.getUnitById.mockResolvedValue(makeUnitDetail({ deletedAt: '2026-11-20T15:00:00.000Z', deletedBy: undefined }))
    renderView(`?status=deleted&unit=${UNIT_ID}`)

    // El panel se vuelve a montar cuando llega el detalle: se consulta de nuevo cada vez.
    const panel = () => within(screen.getByRole('complementary', { name: 'Detalle de la unidad' }))
    await waitFor(() => expect(panel().getByText(/Eliminada el/)).toBeInTheDocument())
    expect(panel().queryByText(/Por /)).not.toBeInTheDocument()
  })

  it('un detalle sin historial de ocupación (o vacío) no rompe el panel', async () => {
    unitApi.getUnitById.mockResolvedValue(makeUnitDetail({ occupancyHistory: undefined }))
    renderView(`?unit=${UNIT_ID}`)

    expect(await screen.findByText('Esta unidad aún no ha tenido familias.')).toBeInTheDocument()
  })
})

describe('UnitsView: la búsqueda sigue a la URL', () => {
  it('un cambio de URL desde afuera (atrás, un enlace) se refleja en el campo de búsqueda', async () => {
    const user = userEvent.setup()
    renderView()
    const searchbox = await screen.findByRole('searchbox', { name: 'Buscar por número, bloque o familia' })
    expect(searchbox).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Ir a la URL' }))

    await waitFor(() => expect(searchbox).toHaveValue('305'))
    await waitFor(() => expect(unitApi.listUnits).toHaveBeenCalledWith({ status: 'all', search: '305', page: 1, limit: 25 }))
    // No se escribe de vuelta lo que ya estaba en la URL: sigue siendo un solo ?q=.
    expect(screen.getByTestId('url')).toHaveTextContent('?q=305')
  })
})

describe('UnitsView: formulario abierto con un enlace directo', () => {
  it('?new=1 sin entrada anterior: Cancelar solo quita el parámetro (no hay a dónde volver)', async () => {
    const user = userEvent.setup()
    renderView('?new=1')
    const dialog = await screen.findByRole('dialog', { name: 'Nueva unidad' })

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva unidad' })).not.toBeInTheDocument())
    expect(screen.getByTestId('url')).toHaveTextContent(/^$/)
  })
})
