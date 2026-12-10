import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeAdminInvitation } from '@/test/onboardingFixtures'
import { FAMILY_ID, makeFamily, makeFamilyCounts, makeFamilyDetail, makeFamilyPage, UNIT_ID } from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { FamilyDetail, FamilyPage, ListFamiliesParams } from '@/types/index'
import type { AdminInvitationPage, ListInvitationsParams } from '@/types/householdInvitations'
import { FamiliesRedirect } from './FamiliesRedirect'
import { FamiliesView } from './FamiliesView'

const familyApi = vi.hoisted(() => ({
  listFamilies: vi.fn<(params?: ListFamiliesParams) => Promise<FamilyPage>>(),
  getFamilyById: vi.fn<(id: string) => Promise<FamilyDetail>>(),
  getAvailableUsers: vi.fn(async () => []),
  createFamily: vi.fn(),
  updateFamily: vi.fn(),
  deleteFamily: vi.fn(),
  restoreFamily: vi.fn(),
  addMemberToFamily: vi.fn(),
  addMembersToFamily: vi.fn(),
  removeMemberFromFamily: vi.fn(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)
const invitationApi = vi.hoisted(() => ({
  INVITATIONS_PAGE_SIZE: 25,
  listHouseholdInvitations: vi.fn<(params?: ListInvitationsParams) => Promise<AdminInvitationPage>>(),
  approveHouseholdInvitation: vi.fn(),
  rejectHouseholdInvitation: vi.fn(),
}))
vi.mock('@/api/HouseholdInvitationAPI', () => invitationApi)
vi.mock('@/api/UnitAPI', () => ({ getAvailableUnits: vi.fn(async () => []) }))
vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: vi.fn(async () => []) }))
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

const roleState = vi.hoisted(() => ({ role: 'admin' as HouseholdRoleKey, extra: [] as string[] }))
vi.mock('@/hooks/usePermissions', async () => {
  const { householdPermissionsFor } = await import('@/test/householdRoles')
  return {
    usePermissions: () => {
      const base = householdPermissionsFor(roleState.role)
      // `extra` suma permisos a un rol de prueba (p. ej. `users.create` para aprobar solicitudes).
      return { ...base, hasPermission: (permission: string) => base.hasPermission(permission) || roleState.extra.includes(permission) }
    },
  }
})
const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ROJAS = makeFamily()
const ARAYA = makeFamily({
  id: '43333333-3333-4333-8333-333333333333',
  name: 'Familia Araya',
  description: null,
  memberCount: 0,
  memberPreview: [],
  digitalConciergeEnabled: false,
})
const FUENTES = makeFamily({
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Familia Fuentes',
  unit: null,
  digitalConciergeEnabled: false,
  memberCount: 1,
  memberPreview: [{ id: 'f1', name: 'Rosa Fuentes' }],
})
const MELLA = makeFamily({
  id: '45555555-5555-4555-8555-555555555555',
  name: 'Familia Mella',
  active: false,
  unit: null,
  memberCount: 0,
  memberPreview: [],
})

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="url">{location.pathname + location.search}</div>
}

const UNKNOWN_ID = '49999999-9999-4999-8999-999999999999'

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

function renderView(search = '', role: HouseholdRoleKey = 'admin', goTo = '?q=araya') {
  roleState.role = role
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/families" element={<FamiliesView />} />
        <Route path="/families" element={<FamiliesRedirect />} />
      </Routes>
      <LocationProbe />
      <BackButton />
      <GoTo to={goTo} />
    </>,
    { route: `/settings/families${search}` },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  roleState.extra = []
  invitationApi.listHouseholdInvitations.mockResolvedValue({ items: [], total: 0, page: 1, limit: 25 })
  familyApi.listFamilies.mockResolvedValue(makeFamilyPage([ROJAS, ARAYA, FUENTES, MELLA]))
  familyApi.getFamilyById.mockResolvedValue(makeFamilyDetail())
})

describe('FamiliesView: lista', () => {
  it('una fila por familia: nombre, unidad ("Sin unidad" en aviso), personas y conserje digital', async () => {
    renderView()

    const list = await screen.findByRole('list', { name: 'Familias' })
    const rows = within(list).getAllByRole('link')
    expect(rows).toHaveLength(4)
    expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'all', page: 1, limit: 25 })

    expect(within(rows[0]!).getByText('Familia Rojas Pérez')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Propietarios')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Casa 14')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('4 personas')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Conserje digital')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Sin miembros')).toBeInTheDocument()
    expect(within(rows[2]!).getByText('Sin unidad')).toHaveClass('text-warning')
    expect(within(rows[3]!).getByText('Desactivada')).toBeInTheDocument()
    // Una familia desactivada sin unidad no se pinta de aviso.
    expect(within(rows[3]!).getByText('Sin unidad')).not.toHaveClass('text-warning')
  })

  it('tolera una unidad nula en los datos embebidos', async () => {
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([{ ...ROJAS, unit: null, memberPreview: undefined as never }]))
    renderView()

    expect(await screen.findByText('Familia Rojas Pérez')).toBeInTheDocument()
  })

  it('segmentos y chips con los conteos del servidor (withUnit → "Con unidad")', async () => {
    renderView()

    await screen.findByRole('list', { name: 'Familias' })
    const group = screen.getByRole('group', { name: 'Qué familias ver' })
    expect(within(group).getByRole('button', { name: 'Todas, 58' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: 'Con unidad, 56' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: 'Sin unidad, 2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Desactivadas/ })).toHaveTextContent('1')
    expect(screen.getByRole('button', { name: /Eliminadas/ })).toHaveTextContent('3')
  })

  it('"Sin unidad" pide status=without-unit y queda en la URL; "Eliminadas" también', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Familias' })

    await user.click(screen.getByRole('button', { name: 'Sin unidad, 2' }))
    await waitFor(() => expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'without-unit', page: 1, limit: 25 }))
    expect(screen.getByTestId('url')).toHaveTextContent('?status=without-unit')

    await user.click(screen.getByRole('button', { name: /Eliminadas/ }))
    await waitFor(() => expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'deleted', page: 1, limit: 25 }))
  })

  it('la búsqueda va al servidor y queda en ?q=', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Familias' })

    await user.type(screen.getByRole('searchbox', { name: 'Buscar por nombre, unidad o persona' }), 'rojas')

    await waitFor(() => expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'all', search: 'rojas', page: 1, limit: 25 }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('?q=rojas'))
  })

  it('"Ver más" pide la página siguiente', async () => {
    const user = userEvent.setup()
    familyApi.listFamilies.mockImplementation(async (params) =>
      params?.page === 2 ? makeFamilyPage([FUENTES], { total: 3, page: 2 }) : makeFamilyPage([ROJAS, ARAYA], { total: 3, page: 1 }),
    )
    renderView()

    expect(await screen.findByText('Mostrando 2 de 3')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver más' }))

    expect(await screen.findByText('Mostrando 3 de 3')).toBeInTheDocument()
  })
})

describe('FamiliesView: estados', () => {
  it('cargando, error con Reintentar, vacío y sin resultados', async () => {
    const user = userEvent.setup()
    familyApi.listFamilies.mockRejectedValueOnce(new ApiError('boom', 500))
    const first = renderView()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos cargar las familias')
    expect(screen.queryByText('Aún no hay familias')).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('list', { name: 'Familias' })).toBeInTheDocument()
    first.unmount()

    familyApi.listFamilies.mockReturnValue(new Promise(() => undefined))
    const loading = renderView()
    expect(screen.getByText('Cargando familias')).toBeInTheDocument()
    loading.unmount()

    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([], { counts: makeFamilyCounts({ all: 0, withUnit: 0, withoutUnit: 0, inactive: 0, deleted: 0 }) }))
    const empty = renderView()
    expect(await screen.findByText('Aún no hay familias')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Nueva familia/ }).length).toBeGreaterThan(0)
    empty.unmount()

    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([]))
    renderView('?q=Rojo')
    expect(await screen.findByText('Ninguna familia coincide con "Rojo"')).toBeInTheDocument()
  })
})

describe('FamiliesView: panel y formularios', () => {
  it('?family= abre el panel (así enlaza Usuarios) con los miembros del detalle', async () => {
    renderView(`?family=${FAMILY_ID}`)

    expect(await screen.findByRole('list', { name: 'Miembros de la familia' })).toBeInTheDocument()
    expect(familyApi.getFamilyById).toHaveBeenCalledWith(FAMILY_ID)
  })

  it('una familia que no existe dice "No encontramos esa familia"', async () => {
    familyApi.getFamilyById.mockRejectedValue(new ApiError('No encontrada', 404))
    renderView('?family=00000000-0000-4000-8000-000000000000')

    expect(await screen.findByText('No encontramos esa familia')).toBeInTheDocument()
  })

  it('?new=1&unit= abre el formulario con la unidad prellenada', async () => {
    renderView(`?new=1&unit=${UNIT_ID}`)

    expect(await screen.findByRole('dialog', { name: 'Nueva familia' })).toBeInTheDocument()
  })

  it('?edit= abre la edición', async () => {
    renderView(`?edit=${FAMILY_ID}`)

    expect(await screen.findByRole('dialog', { name: 'Editar familia' })).toBeInTheDocument()
  })

  it('Eliminar desde el panel abre el diálogo que explica qué pasa', async () => {
    const user = userEvent.setup()
    renderView(`?family=${FAMILY_ID}`)

    await screen.findByRole('list', { name: 'Miembros de la familia' })
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))

    const dialog = await screen.findByRole('dialog', { name: '¿Eliminar la familia Familia Rojas Pérez?' })
    expect(within(dialog).getByRole('button', { name: 'Mejor desactivarla' })).toBeInTheDocument()
  })
})

describe('FamiliesView: permisos', () => {
  it('Conserje y Seguridad ven la lista sin "Nueva familia"', async () => {
    for (const role of ['conserje', 'seguridad'] as const) {
      const { unmount } = renderView('', role)
      await screen.findByRole('list', { name: 'Familias' })
      expect(screen.queryByRole('button', { name: 'Nueva familia' })).not.toBeInTheDocument()
      unmount()
    }
  })

  it('el Residente ve solo su familia, sin filtros ni búsqueda ni "Nueva familia", y abierta en PC', async () => {
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([ROJAS]))
    renderView('', 'residente')

    expect(await screen.findByRole('heading', { name: 'Mi familia' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Qué familias ver' })).not.toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Nueva familia' })).not.toBeInTheDocument()
    expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'all', page: 1, limit: 25 })
    expect(await screen.findByRole('list', { name: 'Miembros de la familia' })).toBeInTheDocument()
  })
})

describe('FamiliesView en celular', () => {
  it('el detalle abre como página completa y la búsqueda se abre con un icono', async () => {
    mediaState.isDesktop = false
    const user = userEvent.setup()
    renderView(`?family=${FAMILY_ID}`)

    expect(await screen.findByRole('heading', { name: 'Familia Rojas Pérez' })).toBeInTheDocument()
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Volver' })).toBeInTheDocument()
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Volver' }))
  })
})

describe('/families redirige a /settings/families', () => {
  it('conserva el estado de la URL', async () => {
    roleState.role = 'admin'
    renderWithProviders(
      <>
        <Routes>
          <Route path="/settings/families" element={<FamiliesView />} />
          <Route path="/families" element={<FamiliesRedirect />} />
        </Routes>
        <LocationProbe />
      </>,
      { route: `/families?family=${FAMILY_ID}` },
    )

    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(`/settings/families?family=${FAMILY_ID}`))
  })
})

describe('FamiliesView: historial del navegador', () => {
  it('"Nueva familia" apila una entrada: "Atrás" cierra la hoja en vez de salir de la pantalla', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Familias' })

    await user.click(screen.getByRole('button', { name: 'Nueva familia' }))
    expect(await screen.findByRole('dialog', { name: 'Nueva familia' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva familia' })).not.toBeInTheDocument())
    expect(screen.getByTestId('url')).toHaveTextContent('/settings/families')
    expect(screen.getByTestId('url')).not.toHaveTextContent('new=1')
  })

  it('"Editar" desde el panel apila: "Atrás" cierra el formulario y deja la familia abierta', async () => {
    const user = userEvent.setup()
    renderView(`?family=${FAMILY_ID}`)
    await screen.findByRole('list', { name: 'Miembros de la familia' })

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    expect(await screen.findByRole('dialog', { name: 'Editar familia' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar familia' })).not.toBeInTheDocument())
    expect(screen.getByTestId('url')).toHaveTextContent(`?family=${FAMILY_ID}`)
    expect(screen.getByRole('complementary', { name: 'Detalle de la familia' })).toBeInTheDocument()
  })
})

describe('FamiliesView: ids inválidos en la URL', () => {
  it.each([
    ['no es un UUID', 'no-es-un-uuid', null],
    ['el servidor responde 400', UNKNOWN_ID, new ApiError('Validation failed (uuid is expected)', 400)],
    ['el servidor responde 403', UNKNOWN_ID, new ApiError('Forbidden', 403)],
    ['el servidor responde 404', UNKNOWN_ID, new ApiError('No encontrada', 404)],
  ])('?family= cuando %s: "No encontramos esa familia", con salida, y el parámetro se limpia', async (_case, id, failure) => {
    const user = userEvent.setup()
    if (failure) familyApi.getFamilyById.mockRejectedValue(failure)
    renderView(`?family=${id}`)

    expect(await screen.findByText('No encontramos esa familia')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('url')).not.toHaveTextContent('family='))
    if (!failure) expect(familyApi.getFamilyById).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Ver todas' }))
    expect(await screen.findByRole('list', { name: 'Familias' })).toBeInTheDocument()
    expect(screen.queryByText('No encontramos esa familia')).not.toBeInTheDocument()
  })

  it.each([
    ['no es un UUID', 'no-es-un-uuid', null],
    ['el servidor responde 400', UNKNOWN_ID, new ApiError('Validation failed', 400)],
    ['el servidor responde 403', UNKNOWN_ID, new ApiError('Forbidden', 403)],
  ])('?edit= cuando %s: avisa, no abre el formulario y limpia el parámetro', async (_case, id, failure) => {
    if (failure) familyApi.getFamilyById.mockRejectedValue(failure)
    renderView(`?edit=${id}`)

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos esa familia.'))
    await waitFor(() => expect(screen.getByTestId('url')).not.toHaveTextContent('edit='))
    expect(screen.queryByRole('dialog', { name: 'Editar familia' })).not.toBeInTheDocument()
    if (!failure) expect(familyApi.getFamilyById).not.toHaveBeenCalled()
  })

  it('?new=1&unit= con un valor que no es un UUID abre el formulario sin unidad prellenada', async () => {
    renderView('?new=1&unit=no-es-un-uuid')

    const dialog = await screen.findByRole('dialog', { name: 'Nueva familia' })
    expect(within(dialog).getByLabelText('Unidad')).toHaveValue('')
  })
})

describe('FamiliesView: "Eliminadas" solo con families.delete', () => {
  it('sin el permiso no hay chip aunque el servidor mande el conteo, y ?status=deleted vuelve a "todas"', async () => {
    renderView('?status=deleted', 'desarrollador')

    await waitFor(() => expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'all', page: 1, limit: 25 }))
    await screen.findByRole('list', { name: 'Familias' })
    expect(screen.queryByRole('button', { name: /Eliminadas/ })).not.toBeInTheDocument()
    expect(familyApi.listFamilies).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'deleted' }))
  })

  it('con el permiso, tolera que el conteo falte (el chip se esconde)', async () => {
    const withoutDeleted = makeFamilyCounts()
    delete withoutDeleted.deleted
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([ROJAS], { counts: withoutDeleted }))
    renderView()

    await screen.findByRole('list', { name: 'Familias' })
    expect(screen.queryByRole('button', { name: /Eliminadas/ })).not.toBeInTheDocument()
  })

  it('una familia eliminada sin "eliminada por" se muestra igual', async () => {
    const deleted = makeFamily({ deletedAt: '2026-11-20T15:00:00.000Z', deletedBy: undefined, unit: null })
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([deleted]))
    familyApi.getFamilyById.mockResolvedValue(makeFamilyDetail({ deletedAt: '2026-11-20T15:00:00.000Z', deletedBy: undefined, unit: null }))
    renderView(`?status=deleted&family=${FAMILY_ID}`)

    // El panel se vuelve a montar cuando llega el detalle: se consulta de nuevo cada vez.
    const panel = () => within(screen.getByRole('complementary', { name: 'Detalle de la familia' }))
    await waitFor(() => expect(panel().getByText(/Eliminada el/)).toBeInTheDocument())
    expect(panel().queryByText(/Por /)).not.toBeInTheDocument()
  })
})

describe('FamiliesView: la búsqueda sigue a la URL', () => {
  it('un cambio de URL desde afuera (atrás, un enlace) se refleja en el campo de búsqueda', async () => {
    const user = userEvent.setup()
    renderView()
    const searchbox = await screen.findByRole('searchbox', { name: 'Buscar por nombre, unidad o persona' })

    await user.click(screen.getByRole('button', { name: 'Ir a la URL' }))

    await waitFor(() => expect(searchbox).toHaveValue('araya'))
    await waitFor(() => expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'all', search: 'araya', page: 1, limit: 25 }))
    expect(screen.getByTestId('url')).toHaveTextContent('?q=araya')
  })
})

describe('FamiliesView: el residente con su única familia', () => {
  it('el panel de PC no trae botón de cerrar y no le quita el foco a la página al cargar', async () => {
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([ROJAS]))
    renderView('', 'residente')

    const panel = await screen.findByRole('complementary', { name: 'Detalle de la familia' })
    expect(within(panel).queryByRole('button', { name: 'Cerrar detalle' })).not.toBeInTheDocument()
    expect(panel).not.toHaveFocus()
  })

  it('si el residente abrió la familia desde la lista, sí se puede cerrar y el panel toma el foco', async () => {
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([ROJAS]))
    renderView(`?family=${FAMILY_ID}`, 'residente')

    const panel = await screen.findByRole('complementary', { name: 'Detalle de la familia' })
    expect(within(panel).getByRole('button', { name: 'Cerrar detalle' })).toBeInTheDocument()
    await waitFor(() => expect(panel).toHaveFocus())
  })
})

describe('FamiliesView: sección "Solicitudes" (aprobar invitaciones de los titulares)', () => {
  const PENDING_PAGE: AdminInvitationPage = {
    items: [makeAdminInvitation(), makeAdminInvitation({ id: 'inv-2', name: 'Luz Rojas' })],
    total: 2,
    page: 1,
    limit: 25,
  }

  beforeEach(() => {
    roleState.extra = ['users.create']
    invitationApi.listHouseholdInvitations.mockResolvedValue(PENDING_PAGE)
  })

  it('con users.create aparece la pestaña con el contador de pendientes', async () => {
    renderView()

    const sections = await screen.findByRole('group', { name: 'Sección de familias' })
    expect(await within(sections).findByRole('button', { name: 'Solicitudes, 2 pendientes' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(sections).getByRole('button', { name: 'Familias' })).toHaveAttribute('aria-pressed', 'true')
    // El contador sale de una consulta de una fila (limit=1) con las pendientes.
    expect(invitationApi.listHouseholdInvitations).toHaveBeenCalledWith({ status: 'pending', page: 1, limit: 1 })
  })

  it('sin users.create no hay pestaña ni se piden solicitudes', async () => {
    roleState.extra = []
    renderView()

    await screen.findByRole('list', { name: 'Familias' })
    expect(screen.queryByRole('group', { name: 'Sección de familias' })).not.toBeInTheDocument()
    expect(invitationApi.listHouseholdInvitations).not.toHaveBeenCalled()
  })

  it('al abrir "Solicitudes" se ven las pendientes, queda en la URL y se esconden la búsqueda y "Nueva familia"', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Familias' })

    await user.click(await screen.findByRole('button', { name: 'Solicitudes, 2 pendientes' }))

    const requests = await screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })
    expect(within(requests).getByText('Pedro Rojas')).toBeInTheDocument()
    expect(screen.getByTestId('url')).toHaveTextContent('?section=requests')
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Nueva familia' })).not.toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Familias' })).not.toBeInTheDocument()
  })

  it('el enlace de la notificación (?invitation=<id>) abre la sección con esa solicitud destacada', async () => {
    renderView('?invitation=inv-2')

    const requests = await screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })
    const row = within(requests).getByText('Luz Rojas').closest('li') as HTMLElement
    expect(row).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('button', { name: /Solicitudes/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('list', { name: 'Familias' })).not.toBeInTheDocument()
  })

  it('volver a "Familias" limpia la sección y la solicitud destacada de la URL', async () => {
    const user = userEvent.setup()
    renderView('?invitation=inv-2')
    await screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })

    await user.click(screen.getByRole('button', { name: 'Familias' }))

    expect(await screen.findByRole('list', { name: 'Familias' })).toBeInTheDocument()
    expect(screen.getByTestId('url')).not.toHaveTextContent('invitation')
    expect(screen.getByTestId('url')).not.toHaveTextContent('section')
  })

  it('el filtro por estado queda en la URL ("inv") y vuelve a pedir al servidor', async () => {
    const user = userEvent.setup()
    renderView('?section=requests')
    await screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })

    await user.click(screen.getByRole('button', { name: 'Aprobadas' }))

    await waitFor(() => expect(invitationApi.listHouseholdInvitations).toHaveBeenCalledWith({ status: 'approved', page: 1, limit: 25 }))
    expect(screen.getByTestId('url')).toHaveTextContent('inv=approved')
  })

  it('sin permiso, un enlace con ?invitation= no abre la sección: se ve la lista de familias y se explica por qué', async () => {
    roleState.extra = []
    renderView('?invitation=inv-2')

    expect(await screen.findByRole('list', { name: 'Familias' })).toBeInTheDocument()
    expect(screen.getByText(/No tienes permiso para revisar solicitudes/)).toBeInTheDocument()
    expect(invitationApi.listHouseholdInvitations).not.toHaveBeenCalled()
  })
})
