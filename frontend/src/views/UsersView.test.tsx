import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ANON, CAMILA, CAMILA_ID, COUNTS, IVAN, IVAN_ID, makePage, makeUser, ROLE_RESIDENT_ID, ROLES, SELF, SELF_ID, SOFIA, SOFIA_ID } from '@/test/userFixtures'
import type { ErasureResult, ListUsersParams, ResendActivationResult, UserListItem, UserPage } from '@/types/userAdmin'
import { UsersView } from './UsersView'

const userApi = vi.hoisted(() => ({
  getUsers: vi.fn<(params?: ListUsersParams) => Promise<UserPage>>(),
  getUserById: vi.fn<(id: string) => Promise<UserListItem>>(),
  disableUser: vi.fn<(id: string) => Promise<{ message: string; affected: number }>>(),
  enableUser: vi.fn<(id: string) => Promise<{ message: string; affected: number }>>(),
  resendActivation: vi.fn<(id: string) => Promise<ResendActivationResult>>(),
  eraseUserData: vi.fn<(id: string) => Promise<ErasureResult>>(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  getFamilyOptions: vi.fn(async () => []),
}))
vi.mock('@/api/UserAPI', () => userApi)

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const biometricsApi = vi.hoisted(() => ({ listBiometricUsers: vi.fn() }))
vi.mock('@/api/BiometricsAPI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/BiometricsAPI')>()),
  listBiometricUsers: biometricsApi.listBiometricUsers,
}))

const roleApi = vi.hoisted(() => ({ listRoles: vi.fn() }))
vi.mock('@/api/RoleAPI', () => roleApi)

vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: vi.fn(async () => []) }))

const session = vi.hoisted(() => ({ permissions: [] as string[], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => session.permissions.includes(permission),
    hasAnyPermission: (...permissions: string[]) => permissions.some((permission) => session.permissions.includes(permission)),
    isSuperAdmin: session.isSuperAdmin,
    userPermissions: session.permissions,
    user: { id: SELF_ID, name: 'Benjamín Muñoz' },
  }),
}))

const media = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

// Rango: el actor tiene los permisos de los roles que modifica (Residente) y los de un administrador.
const ADMIN_PERMISSIONS = ['users.read', 'users.update', 'users.create', 'roles.read', 'visits.read', 'condominium.view-all', 'families.read']
const ALL_ROWS = [SELF, CAMILA, SOFIA, IVAN, ANON]

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="url">{location.search}</div>
}

const UNKNOWN_ID = '99999999-9999-4999-8999-999999999990'

/** El botón "Atrás" del navegador (o del celular). */
function BackButton() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Atrás del navegador
    </button>
  )
}

/** "Atrás" del navegador: con una hoja abierta el resto de la página queda inerte, por eso un clic directo. */
const goBack = () => fireEvent.click(screen.getByText('Atrás del navegador'))

function renderView(search = '') {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/users" element={<UsersView />} />
      </Routes>
      <LocationProbe />
      <BackButton />
    </>,
    { route: `/settings/users${search}` },
  )
}

const currentSearch = () => screen.getByTestId('url').textContent ?? ''
const lastParams = () => userApi.getUsers.mock.calls.at(-1)?.[0]
const panel = () => within(screen.getByRole('complementary', { name: 'Detalle del usuario' }))
async function findPanel(name: string | RegExp) {
  await screen.findByRole('heading', { name })
  return panel()
}

beforeEach(() => {
  vi.clearAllMocks()
  session.permissions = ADMIN_PERMISSIONS
  session.isSuperAdmin = false
  media.isDesktop = true
  roleApi.listRoles.mockResolvedValue(ROLES)
  userApi.getUsers.mockResolvedValue(makePage(ALL_ROWS, { total: 142 }))
  userApi.getUserById.mockRejectedValue(new ApiError('no', 404))
  userApi.disableUser.mockResolvedValue({ message: 'ok', affected: 1 })
  userApi.enableUser.mockResolvedValue({ message: 'ok', affected: 1 })
  userApi.resendActivation.mockResolvedValue({ activationEmailSent: true, activationEmailSentAt: '2026-12-07T12:00:00.000Z' })
  userApi.eraseUserData.mockResolvedValue({ criterion: 'userId', id: IVAN_ID, complete: true })
})

describe('UsersView: lista', () => {
  it('cabecera, búsqueda, "Nuevo usuario", filtros con los conteos del servidor y el pie de la lista', async () => {
    renderView()

    expect(screen.getByRole('heading', { level: 1, name: 'Usuarios' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Buscar por nombre, correo o RUT' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nuevo usuario' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Todos, ${COUNTS.all}` })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Activos, 128' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Por activar, 9' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Deshabilitados, 4' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Anonimizados/ })).toHaveTextContent('1')
    expect(screen.getByText('Mostrando 5 de 142')).toBeInTheDocument()
  })

  it('cada fila: persona, estado y "Tú" en la propia; solo se pintan por activar y deshabilitadas', async () => {
    renderView()

    const self = await screen.findByRole('link', { name: /Benjamín Muñoz/ })
    expect(within(self).getByText('Tú')).toBeInTheDocument()
    const sofia = screen.getByRole('link', { name: /Sofía Rojas/ })
    expect(within(sofia).getByText('Por activar')).toHaveClass('text-warning')
    expect(within(screen.getByRole('link', { name: /Iván Mella/ })).getByText('Deshabilitada')).toHaveClass('text-danger')
    expect(within(screen.getByRole('link', { name: /Usuario eliminado/ })).getByText('Anonimizada')).toBeInTheDocument()
    // "Activa" va en gris, sin color de estado.
    expect(within(screen.getByRole('link', { name: /Camila Rojas/ })).getByText('Activa')).toHaveClass('text-fg-muted')
    expect(screen.queryByText('anonimizada@correo.cl')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('vigilia.invalid')
  })

  it('la lista dice la familia y la unidad de cada cuenta', async () => {
    renderView()

    const camila = await screen.findByRole('link', { name: /Camila Rojas/ })
    expect(camila).toHaveTextContent('Familia Rojas Pérez')
    expect(camila).toHaveTextContent('Casa 14')
    expect(screen.getByRole('link', { name: /Iván Mella/ })).toHaveTextContent('Sin unidad')
    expect(screen.getByRole('link', { name: /Benjamín Muñoz/ })).toHaveTextContent('Sin familia')
  })

  it('el super administrador ve además el condominio de cada cuenta', async () => {
    session.isSuperAdmin = true
    userApi.getUsers.mockResolvedValue(makePage([makeUser({ organization: { id: 'o', name: 'Condominio Los Aromos' } })]))
    renderView()

    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toHaveTextContent('Condominio Los Aromos')
  })

  it('pide la primera página al servidor sin parámetros vacíos', async () => {
    renderView()

    await screen.findByRole('link', { name: /Camila Rojas/ })

    expect(userApi.getUsers).toHaveBeenCalledWith({ page: 1, limit: 25 })
  })

  it('"Ver más" pide la siguiente página y suma las filas', async () => {
    const third = makeUser({ id: '66666666-6666-4666-8666-666666666666', name: 'Rosa Fuentes', email: 'rosa@correo.cl' })
    userApi.getUsers.mockImplementation(async (params) =>
      params?.page === 2 ? makePage([third], { total: 3, page: 2 }) : makePage([SELF, CAMILA], { total: 3 }),
    )
    renderView()

    await userEvent.click(await screen.findByRole('button', { name: 'Ver más' }))

    expect(await screen.findByRole('link', { name: /Rosa Fuentes/ })).toBeInTheDocument()
    expect(lastParams()).toEqual({ page: 2, limit: 25 })
    expect(screen.getByText('Mostrando 3 de 3')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })
})

describe('UsersView: filtros y búsqueda (en el servidor y en la URL)', () => {
  it('un estado filtra en el servidor y queda en la URL', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    await userEvent.click(screen.getByRole('button', { name: 'Por activar, 9' }))

    await waitFor(() => expect(lastParams()).toEqual({ status: 'pending', page: 1, limit: 25 }))
    expect(currentSearch()).toBe('?status=pending')
    expect(screen.getByRole('button', { name: 'Por activar, 9' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('"Anonimizados" es un chip que se enciende y se apaga', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    await userEvent.click(screen.getByRole('button', { name: /^Anonimizados/ }))
    await waitFor(() => expect(lastParams()).toMatchObject({ status: 'anonymized' }))
    expect(screen.getByRole('button', { name: /^Anonimizados/ })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: /^Anonimizados/ }))
    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('el selector de rol ofrece los roles reales de GET /roles', async () => {
    renderView()
    const select = await screen.findByRole('combobox', { name: 'Filtrar por rol' })

    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(ROLES.length + 1))
    expect(within(select).getByRole('option', { name: 'Todos los roles' })).toBeInTheDocument()
    for (const role of ROLES) expect(within(select).getByRole('option', { name: role.name })).toBeInTheDocument()

    await userEvent.selectOptions(select, 'Residente')

    await waitFor(() => expect(lastParams()).toMatchObject({ role: ROLE_RESIDENT_ID }))
    expect(currentSearch()).toBe(`?role=${ROLE_RESIDENT_ID}`)
  })

  it('sin roles.read no hay selector de rol (no se inventan roles fijos)', async () => {
    session.permissions = ADMIN_PERMISSIONS.filter((permission) => permission !== 'roles.read')
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    expect(screen.queryByRole('combobox', { name: 'Filtrar por rol' })).not.toBeInTheDocument()
  })

  it('buscar escribe ?q= y consulta al servidor', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar por nombre, correo o RUT' }), 'rojas')

    await waitFor(() => expect(lastParams()).toEqual({ search: 'rojas', page: 1, limit: 25 }))
    expect(currentSearch()).toBe('?q=rojas')
  })

  it('un enlace con ?q= y ?status= llega ya filtrado y con el campo escrito', async () => {
    renderView('?q=sofia&status=pending')

    expect(screen.getByRole('searchbox', { name: 'Buscar por nombre, correo o RUT' })).toHaveValue('sofia')
    await screen.findByRole('link', { name: /Camila Rojas/ })
    expect(userApi.getUsers).toHaveBeenCalledWith({ search: 'sofia', status: 'pending', page: 1, limit: 25 })
  })

  it('sin resultados: lo dice y "Limpiar" devuelve la lista', async () => {
    userApi.getUsers.mockImplementation(async (params) => (params?.search ? makePage([], { total: 0 }) : makePage(ALL_ROWS)))
    renderView('?q=rojo')

    expect(await screen.findByText('Nadie coincide con "rojo"')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))

    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
    expect(currentSearch()).toBe('')
    expect(screen.getByRole('searchbox', { name: 'Buscar por nombre, correo o RUT' })).toHaveValue('')
  })
})

describe('UsersView: estados de la página', () => {
  it('cargando: esqueleto', () => {
    userApi.getUsers.mockReturnValue(new Promise(() => undefined))
    renderView()

    expect(screen.getByText('Cargando usuarios')).toBeInTheDocument()
  })

  it('vacío: invita a crear la primera cuenta', async () => {
    userApi.getUsers.mockResolvedValue(makePage([], { total: 0 }))
    renderView()

    expect(await screen.findByText('Aún no hay usuarios')).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: 'Nuevo usuario' }).at(-1) as HTMLElement)
    expect(currentSearch()).toBe('?new=1')
  })

  it('error: lo dice (no se confunde con vacío) y "Reintentar" vuelve a pedir', async () => {
    userApi.getUsers.mockRejectedValueOnce(new ApiError('boom', 500))
    renderView()

    expect(await screen.findByText('No pudimos cargar los usuarios')).toBeInTheDocument()
    expect(screen.queryByText('Aún no hay usuarios')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
  })

  it('un enlace a una cuenta que no existe: "No encontramos esa cuenta"', async () => {
    renderView('?user=00000000-0000-4000-8000-000000000000')

    expect(await screen.findByText('No encontramos esa cuenta')).toBeInTheDocument()
  })
})

describe('UsersView: detalle', () => {
  it('tocar una fila abre el panel y deja ?user= en la URL', async () => {
    renderView()

    await userEvent.click(await screen.findByRole('link', { name: /Camila Rojas/ }))

    const detail = await findPanel('Camila Rojas')
    expect(currentSearch()).toBe(`?user=${CAMILA_ID}`)
    expect(detail.getByText('Cuenta activa')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Camila Rojas/ })).toHaveAttribute('aria-current', 'true')
  })

  it('sin selección, el panel invita a elegir', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    expect(screen.getByText('Elige una persona para ver su detalle.')).toBeInTheDocument()
  })

  it('un enlace directo ?user= abre el panel aunque la cuenta no esté en la página cargada', async () => {
    userApi.getUsers.mockResolvedValue(makePage([SELF], { total: 2 }))
    userApi.getUserById.mockResolvedValue(CAMILA)
    renderView(`?user=${CAMILA_ID}`)

    await findPanel('Camila Rojas')
    expect(userApi.getUserById).toHaveBeenCalledWith(CAMILA_ID)
  })

  it('el panel muestra "Vive en" con el enlace a la familia', async () => {
    renderView(`?user=${CAMILA_ID}`)

    const detail = await findPanel('Camila Rojas')
    expect(detail.getByRole('link', { name: /Ver la familia/ })).toHaveAttribute('href', expect.stringContaining('/settings/families?family='))
  })

  it('Cerrar quita ?user=', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')

    await userEvent.click(detail.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(currentSearch()).toBe(''))
  })
})

describe('UsersView: acciones', () => {
  it('Deshabilitar abre la hoja con el aviso legal y la fecha exacta; al confirmar deshabilita', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')

    await userEvent.click(detail.getByRole('button', { name: 'Deshabilitar' }))

    const sheet = await screen.findByRole('dialog', { name: '¿Deshabilitar a Camila Rojas?' })
    expect(within(sheet).getByText(/la cuenta se anonimiza de forma irreversible/)).toBeInTheDocument()
    expect(within(sheet).getByText(/en 30 días \(el \d{1,2} de \w+( de \d{4})?\)/)).toBeInTheDocument()
    expect(within(sheet).getByText(/Sus vehículos se borran y sus visitas quedan a nombre de "Usuario eliminado"/)).toBeInTheDocument()
    expect(userApi.disableUser).not.toHaveBeenCalled()

    await userEvent.click(within(sheet).getByRole('button', { name: 'Deshabilitar' }))

    await waitFor(() => expect(userApi.disableUser).toHaveBeenCalledWith(CAMILA_ID))
    expect(toastMock.success).toHaveBeenCalledWith('Camila Rojas quedó deshabilitada.')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '¿Deshabilitar a Camila Rojas?' })).not.toBeInTheDocument())
  })

  it('si el servidor rechaza deshabilitar, el error queda dentro de la hoja y no se cierra', async () => {
    userApi.disableUser.mockRejectedValue(new ApiError('No puedes modificar a este usuario: tiene permisos que tú no tienes', 403))
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')
    await userEvent.click(detail.getByRole('button', { name: 'Deshabilitar' }))

    const sheet = await screen.findByRole('dialog', { name: '¿Deshabilitar a Camila Rojas?' })
    await userEvent.click(within(sheet).getByRole('button', { name: 'Deshabilitar' }))

    expect(await within(sheet).findByRole('alert')).toHaveTextContent('tiene permisos que tú no tienes')
  })

  it('Cancelar no deshabilita', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')
    await userEvent.click(detail.getByRole('button', { name: 'Deshabilitar' }))

    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }))

    expect(userApi.disableUser).not.toHaveBeenCalled()
  })

  it('Habilitar una cuenta deshabilitada, sin confirmación', async () => {
    renderView(`?user=${IVAN_ID}`)
    const detail = await findPanel('Iván Mella')

    await userEvent.click(detail.getByRole('button', { name: 'Habilitar' }))

    await waitFor(() => expect(userApi.enableUser).toHaveBeenCalledWith(IVAN_ID))
    expect(toastMock.success).toHaveBeenCalledWith('Iván Mella ya puede entrar de nuevo.')
  })

  it('habilitar una cuenta ya anonimizada (409): el aviso de que no se puede recuperar', async () => {
    userApi.enableUser.mockRejectedValue(new ApiError('Esta cuenta ya fue anonimizada (Ley 21.719): no se puede volver a habilitar.', 409))
    renderView(`?user=${IVAN_ID}`)
    const detail = await findPanel('Iván Mella')

    await userEvent.click(detail.getByRole('button', { name: 'Habilitar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('anonimizada')))
  })

  it('no existe "Eliminar usuario": la baja es Deshabilitar', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')

    expect(detail.queryByRole('button', { name: /Eliminar/ })).not.toBeInTheDocument()
  })

  it('Editar abre el formulario con ?edit= y los datos de la cuenta', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')

    await userEvent.click(detail.getByRole('button', { name: 'Editar' }))

    expect(await screen.findByRole('heading', { name: 'Editar usuario' })).toBeInTheDocument()
    expect(currentSearch()).toContain(`edit=${CAMILA_ID}`)
    expect(screen.getByLabelText('Nombre completo')).toHaveValue('Camila Rojas')
  })

  it('un solo sin users.create: no hay "Nuevo usuario" y ?new=1 no abre nada', async () => {
    session.permissions = ADMIN_PERMISSIONS.filter((permission) => permission !== 'users.create')
    renderView('?new=1')
    await screen.findByRole('link', { name: /Camila Rojas/ })

    expect(screen.queryByRole('button', { name: 'Nuevo usuario' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Nuevo usuario' })).not.toBeInTheDocument()
  })

  it('"Nuevo usuario" abre la hoja de alta con ?new=1', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    await userEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }))

    expect(await screen.findByRole('heading', { name: 'Nuevo usuario' })).toBeInTheDocument()
    expect(currentSearch()).toBe('?new=1')
  })
})

describe('UsersView: reenviar el correo', () => {
  it('reenvía, confirma "Correo reenviado" en el panel y avisa dónde llegará', async () => {
    renderView(`?user=${SOFIA_ID}`)
    const detail = await findPanel('Sofía Rojas')

    await userEvent.click(detail.getByRole('button', { name: 'Reenviar el correo' }))

    await waitFor(() => expect(userApi.resendActivation).toHaveBeenCalledWith(SOFIA_ID))
    expect(await screen.findByText('Correo reenviado')).toBeInTheDocument()
    expect(screen.getByText('Le llegará en unos minutos a sofia.rojas@correo.cl.')).toBeInTheDocument()
  })

  it('429 (menos de 60 s desde el último envío): mensaje claro en el panel', async () => {
    userApi.resendActivation.mockRejectedValue(new ApiError('Ya reenviamos el correo hace un momento. Espera un minuto antes de volver a intentarlo.', 429))
    renderView(`?user=${SOFIA_ID}`)
    const detail = await findPanel('Sofía Rojas')

    await userEvent.click(detail.getByRole('button', { name: 'Reenviar el correo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Espera un minuto antes de volver a intentarlo.')
    expect(screen.queryByText('Correo reenviado')).not.toBeInTheDocument()
  })

  it('solo las cuentas por activar lo ofrecen', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')

    expect(detail.queryByRole('button', { name: 'Reenviar el correo' })).not.toBeInTheDocument()
  })
})

describe('UsersView: borrar sus datos ahora', () => {
  it('con privacy.manage: pide confirmar que es irreversible y recién entonces borra', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'privacy.manage']
    renderView(`?user=${IVAN_ID}`)
    const detail = await findPanel('Iván Mella')

    await userEvent.click(detail.getByRole('button', { name: 'Borrar sus datos ahora' }))

    const sheet = await screen.findByRole('dialog', { name: '¿Borrar ahora los datos de Iván Mella?' })
    expect(within(sheet).getByText(/No se puede deshacer ni volver a habilitar la cuenta/)).toBeInTheDocument()
    const confirm = within(sheet).getByRole('button', { name: 'Borrar sus datos ahora' })
    expect(confirm).toBeDisabled()

    await userEvent.click(within(sheet).getByRole('checkbox', { name: 'Entiendo que es irreversible.' }))
    expect(confirm).toBeEnabled()
    await userEvent.click(confirm)

    await waitFor(() => expect(userApi.eraseUserData).toHaveBeenCalledWith(IVAN_ID))
    expect(toastMock.success).toHaveBeenCalledWith('Los datos de la cuenta se borraron.')
  })

  it('sin privacy.manage: el botón no existe', async () => {
    renderView(`?user=${IVAN_ID}`)
    const detail = await findPanel('Iván Mella')

    expect(detail.getByRole('button', { name: 'Habilitar' })).toBeInTheDocument()
    expect(detail.queryByRole('button', { name: 'Borrar sus datos ahora' })).not.toBeInTheDocument()
  })

  it('una cuenta de personal: el administrador no la ve, y el motivo está en el panel', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'privacy.manage']
    const staff = makeUser({ id: 'staff', name: 'Julia Conserje', status: 'disabled', deletedAt: '2026-12-07T12:00:00.000Z', roles: [{ id: ROLES[2].id, name: 'Conserje' }], family: null })
    userApi.getUsers.mockResolvedValue(makePage([SELF, staff]))
    renderView('?user=staff')
    const detail = await findPanel('Julia Conserje')

    expect(detail.queryByRole('button', { name: 'Borrar sus datos ahora' })).not.toBeInTheDocument()
    expect(detail.getByText(/solo el super administrador puede borrar sus datos/)).toBeInTheDocument()
  })

  it('si el servidor lo rechaza (403 de personal), el mensaje queda en la hoja', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'privacy.manage']
    userApi.eraseUserData.mockRejectedValue(new ApiError('Solo la plataforma (super-admin) puede anonimizar una cuenta de personal del condominio', 403))
    renderView(`?user=${IVAN_ID}`)
    const detail = await findPanel('Iván Mella')
    await userEvent.click(detail.getByRole('button', { name: 'Borrar sus datos ahora' }))
    const sheet = await screen.findByRole('dialog')
    await userEvent.click(within(sheet).getByRole('checkbox'))

    await userEvent.click(within(sheet).getByRole('button', { name: 'Borrar sus datos ahora' }))

    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Solo la plataforma')
  })
})

describe('UsersView: permisos y rango', () => {
  it('la propia cuenta no se deshabilita y lo dice en el panel', async () => {
    session.permissions = [...ADMIN_PERMISSIONS]
    renderView(`?user=${SELF_ID}`)
    const detail = await findPanel(/Benjamín Muñoz/)

    expect(detail.queryByRole('button', { name: 'Deshabilitar' })).not.toBeInTheDocument()
    expect(detail.getByText(/no puedes deshabilitarla/)).toBeInTheDocument()
  })

  it('una cuenta con más permisos que el actor: ninguna acción y el motivo a la vista', async () => {
    session.permissions = ['users.read', 'users.update', 'roles.read', 'visits.read']
    renderView(`?user=${SELF_ID}`)
    const detail = await findPanel(/Benjamín Muñoz/)

    expect(detail.getByText(/Tiene permisos que tu cuenta no tiene/)).toBeInTheDocument()
    expect(detail.queryByRole('button', { name: /Deshabilitar|Editar/ })).not.toBeInTheDocument()
  })
})

describe('UsersView: celular', () => {
  beforeEach(() => {
    media.isDesktop = false
  })

  it('la búsqueda se abre con el botón de lupa y todos los filtros siguen disponibles', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Buscar usuario' }))
    expect(screen.getByRole('searchbox', { name: 'Buscar por nombre, correo o RUT' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Por activar, 9' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Anonimizados/ })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Filtrar por rol' })).toBeInTheDocument()
  })

  it('el detalle es una página completa con el pie de acciones', async () => {
    renderView(`?user=${CAMILA_ID}`)

    await screen.findByRole('heading', { name: 'Camila Rojas' })
    const page = within(screen.getByRole('dialog', { name: 'Detalle del usuario' }))
    expect(page.getByRole('button', { name: 'Deshabilitar' })).toBeInTheDocument()
    expect(page.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
  })

  it('el botón de alta se llama "Nuevo"', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    expect(screen.getByRole('button', { name: 'Nuevo usuario' })).toHaveTextContent('Nuevo')
  })
})

describe('UsersView: datos de la lista', () => {
  it('usa status (no el dato fantasma "confirmed"): ninguna cuenta activa aparece como pendiente', async () => {
    userApi.getUsers.mockResolvedValue(makePage([{ ...CAMILA, emailVerified: true, status: 'active' }]))
    renderView()

    const row = await screen.findByRole('link', { name: /Camila Rojas/ })
    expect(within(row).queryByText('Por activar')).not.toBeInTheDocument()
    expect(within(row).getByText('Activa')).toBeInTheDocument()
  })
})

describe('UsersView: historial del navegador', () => {
  it('"Nuevo usuario" apila una entrada: "Atrás" cierra la hoja en vez de salir de la pantalla', async () => {
    renderView()
    await screen.findByRole('link', { name: /Camila Rojas/ })

    await userEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }))
    expect(await screen.findByRole('heading', { name: 'Nuevo usuario' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Nuevo usuario' })).not.toBeInTheDocument())
    expect(currentSearch()).toBe('')
  })

  it('"Editar" desde el panel apila: "Atrás" cierra el formulario y deja la cuenta abierta', async () => {
    renderView(`?user=${CAMILA_ID}`)
    const detail = await findPanel('Camila Rojas')

    await userEvent.click(detail.getByRole('button', { name: 'Editar' }))
    expect(await screen.findByRole('heading', { name: 'Editar usuario' })).toBeInTheDocument()
    goBack()

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Editar usuario' })).not.toBeInTheDocument())
    expect(currentSearch()).toBe(`?user=${CAMILA_ID}`)
    expect(panel().getByRole('heading', { name: 'Camila Rojas' })).toBeInTheDocument()
  })
})

describe('UsersView: ids inválidos en la URL', () => {
  it.each([
    ['no es un UUID', 'no-es-un-uuid', null],
    ['el servidor responde 400', UNKNOWN_ID, new ApiError('Validation failed (uuid is expected)', 400)],
    ['el servidor responde 403', UNKNOWN_ID, new ApiError('Forbidden', 403)],
    ['el servidor responde 404', UNKNOWN_ID, new ApiError('No encontrada', 404)],
  ])('?user= cuando %s: "No encontramos esa cuenta", con salida, y el parámetro se limpia', async (_case, id, failure) => {
    if (failure) userApi.getUserById.mockRejectedValue(failure)
    renderView(`?user=${id}`)

    expect(await screen.findByText('No encontramos esa cuenta')).toBeInTheDocument()
    await waitFor(() => expect(currentSearch()).toBe(''))
    if (!failure) expect(userApi.getUserById).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Ver todos' }))
    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
    expect(screen.queryByText('No encontramos esa cuenta')).not.toBeInTheDocument()
  })

  it.each([
    ['no es un UUID', 'no-es-un-uuid', null],
    ['el servidor responde 400', UNKNOWN_ID, new ApiError('Validation failed', 400)],
  ])('?edit= cuando %s: avisa, no abre el formulario y limpia el parámetro', async (_case, id, failure) => {
    if (failure) userApi.getUserById.mockRejectedValue(failure)
    renderView(`?edit=${id}`)

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos esa cuenta.'))
    await waitFor(() => expect(currentSearch()).toBe(''))
    expect(screen.queryByRole('heading', { name: 'Editar usuario' })).not.toBeInTheDocument()
    if (!failure) expect(userApi.getUserById).not.toHaveBeenCalled()
  })
})

describe('UsersView: un filtro nuevo mientras llega la lista', () => {
  it('atenúa la lista anterior y la deja inerte (no se abren filas viejas) hasta que llega la nueva', async () => {
    let release: (page: UserPage) => void = () => undefined
    userApi.getUsers.mockImplementation((params) =>
      params?.status === 'disabled'
        ? new Promise<UserPage>((resolve) => {
            release = resolve
          })
        : Promise.resolve(makePage(ALL_ROWS, { total: 142 })),
    )
    renderView()
    const list = await screen.findByRole('list', { name: 'Usuarios' })
    expect(list).not.toHaveAttribute('aria-busy')
    expect(list).not.toHaveAttribute('inert')

    await userEvent.click(screen.getByRole('button', { name: 'Deshabilitados, 4' }))

    await waitFor(() => expect(screen.getByRole('list', { name: 'Usuarios' })).toHaveAttribute('aria-busy', 'true'))
    expect(screen.getByRole('list', { name: 'Usuarios' })).toHaveAttribute('inert')

    release(makePage([IVAN], { total: 1 }))
    await waitFor(() => expect(screen.getByRole('list', { name: 'Usuarios' })).not.toHaveAttribute('aria-busy'))
    expect(screen.getByRole('list', { name: 'Usuarios' })).not.toHaveAttribute('inert')
    expect(within(screen.getByRole('list', { name: 'Usuarios' })).getAllByRole('link')).toHaveLength(1)
  })
})

describe('UsersView: Registro de rostro', () => {
  const FACE_ROW = { userId: 'u-1', name: 'Marcela Díaz', consentGrantedAt: '2026-12-10T14:00:00.000Z', activePoses: 5, enrolled: true }

  beforeEach(() => {
    biometricsApi.listBiometricUsers.mockResolvedValue({ items: [FACE_ROW], total: 1, page: 1, limit: 25 })
  })

  it('sin el permiso biometrics.manage no aparece el control y un enlace directo cae en "Cuentas"', async () => {
    renderView('?view=face')

    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Vista de usuarios' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Registro de rostro' })).not.toBeInTheDocument()
    expect(biometricsApi.listBiometricUsers).not.toHaveBeenCalled()
  })

  it('con el permiso aparece "Cuentas | Registro de rostro", con Cuentas elegida', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'biometrics.manage']
    renderView()

    const group = await screen.findByRole('group', { name: 'Vista de usuarios' })
    expect(within(group).getByRole('button', { name: 'Cuentas' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(group).getByRole('button', { name: 'Registro de rostro' })).toHaveAttribute('aria-pressed', 'false')
    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
  })

  it('elegir "Registro de rostro" lo guarda en la URL, muestra la lista y se puede volver a las cuentas', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'biometrics.manage']
    renderView()

    await userEvent.click(await screen.findByRole('button', { name: 'Registro de rostro' }))

    expect(await screen.findByRole('heading', { name: 'Registro de rostro' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /^Marcela Díaz/ })).toBeInTheDocument()
    expect(currentSearch()).toContain('view=face')
    expect(screen.getByRole('button', { name: 'Registro de rostro' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('link', { name: /Camila Rojas/ })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Cuentas' }))

    expect(await screen.findByRole('link', { name: /Camila Rojas/ })).toBeInTheDocument()
    expect(currentSearch()).not.toContain('view=')
  })

  it('un enlace directo con el permiso abre la lista de rostro', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'biometrics.manage']
    renderView('?view=face')

    expect(await screen.findByRole('button', { name: /^Marcela Díaz/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Usuarios' })).toBeInTheDocument()
  })
})
