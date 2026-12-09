import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import {
  ACTIVE_ROLES,
  ADMIN_ROLE,
  CONCIERGE_ID,
  GARDEN_ID,
  GARDEN_ROLE,
  GUARD_ID,
  GUARD_ROLE,
  makeRole,
  PERMISSIONS,
  STORAGE_ID,
  STORAGE_ROLE,
  SUPER_ROLE,
} from '@/test/roleFixtures'
import type { DeletedRoleView, RolePayload, RoleView } from '@/types/roles'
import { RolesView } from './RolesView'

const roleApi = vi.hoisted(() => ({
  listRoles: vi.fn<() => Promise<RoleView[]>>(),
  listDeletedRoles: vi.fn<() => Promise<DeletedRoleView[]>>(),
  getAvailablePermissions: vi.fn(),
  createRole: vi.fn<(payload: RolePayload) => Promise<RoleView>>(),
  updateRole: vi.fn<(id: string, payload: RolePayload) => Promise<RoleView>>(),
  deleteRole: vi.fn<(id: string) => Promise<void>>(),
  restoreRole: vi.fn<(id: string) => Promise<RoleView>>(),
}))
vi.mock('@/api/RoleAPI', async () => {
  const actual = await vi.importActual<typeof import('@/api/RoleAPI')>('@/api/RoleAPI')
  return { ...actual, ...roleApi }
})
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const session = vi.hoisted(() => ({ permissions: [] as string[], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => session.permissions.includes(permission),
    hasAnyPermission: (...permissions: string[]) => permissions.some((permission) => session.permissions.includes(permission)),
    isSuperAdmin: session.isSuperAdmin,
    userPermissions: session.permissions,
    user: { id: 'u-1', name: 'Benjamín Muñoz' },
  }),
}))

const media = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const CREATED_ID = 'c0000000-0000-4000-8000-0000000000aa'
const ADMIN_VIEWER = ['roles.read', 'users.read', 'users.update']
const SUPER_ADMIN_PERMISSIONS = [...ADMIN_VIEWER, 'roles.create', 'roles.update', 'roles.delete', 'cameras.update']

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="url">{`${location.pathname}${location.search}`}</div>
}

function renderView(route = '/settings/roles', as: 'admin' | 'super' = 'admin') {
  session.permissions = as === 'super' ? SUPER_ADMIN_PERMISSIONS : ADMIN_VIEWER
  session.isSuperAdmin = as === 'super'
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/roles" element={<RolesView />} />
        <Route path="/403" element={<p>Sin acceso</p>} />
      </Routes>
      <LocationProbe />
    </>,
    { route },
  )
}

const url = () => screen.getByTestId('url').textContent
const rows = () => within(screen.getByRole('list', { name: 'Roles' })).getAllByRole('link')
const panel = () => screen.getByRole('complementary', { name: 'Detalle del rol' })

beforeEach(() => {
  vi.clearAllMocks()
  media.isDesktop = true
  roleApi.listRoles.mockResolvedValue(ACTIVE_ROLES)
  roleApi.listDeletedRoles.mockResolvedValue([GUARD_ROLE])
  roleApi.getAvailablePermissions.mockResolvedValue(PERMISSIONS)
  roleApi.updateRole.mockResolvedValue(GARDEN_ROLE)
  roleApi.deleteRole.mockResolvedValue(undefined)
  roleApi.restoreRole.mockResolvedValue(GUARD_ROLE)
})

describe('RolesView: lista (quien solo puede leer)', () => {
  it('muestra cada rol con su tipo, sus personas y cuánto puede hacer, y no ofrece gestionarlos', async () => {
    renderView()

    expect(await screen.findByRole('heading', { name: 'Roles y permisos' })).toBeInTheDocument()
    expect(screen.getByText('Qué puede hacer cada persona según su rol.')).toBeInTheDocument()
    await screen.findByRole('list', { name: 'Roles' })
    expect(rows()).toHaveLength(5)

    const concierge = rows().find((row) => row.textContent?.includes('Conserje'))
    expect(concierge).toHaveTextContent('De sistema')
    expect(concierge).toHaveTextContent('12 personas')
    expect(concierge).toHaveTextContent(`Puede 4 de ${PERMISSIONS.length}`)
    const garden = rows().find((row) => row.textContent?.includes('Jardinería'))
    expect(garden).toHaveTextContent('Personalizado')
    expect(garden).toHaveTextContent('3 personas')
    expect(rows().find((row) => row.textContent?.includes('Super Administrador'))).toHaveTextContent('1 persona')

    expect(screen.queryByRole('button', { name: 'Nuevo rol' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Tipo de rol' })).not.toBeInTheDocument()
    expect(roleApi.listDeletedRoles).not.toHaveBeenCalled()
  })

  it('quien solo puede leer también ve los totales de la lista', async () => {
    renderView()
    await screen.findByRole('list', { name: 'Roles' })
    expect(screen.getByText('5 roles · 3 de sistema · 2 personalizados')).toBeInTheDocument()
  })

  it('el super administrador ve la misma línea de totales además del filtro por tipo', async () => {
    renderView('/settings/roles', 'super')
    await screen.findByRole('list', { name: 'Roles' })
    expect(screen.getByText('5 roles · 3 de sistema · 2 personalizados')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Tipo de rol' })).toBeInTheDocument()
  })

  it('cada fila es un enlace que abre el detalle en la URL', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Roles' })

    expect(screen.getByText('Elige un rol para ver qué puede hacer.')).toBeInTheDocument()
    await user.click(rows().find((row) => row.textContent?.includes('Conserje')) as HTMLElement)

    expect(url()).toBe(`/settings/roles?role=${CONCIERGE_ID}`)
    expect(within(panel()).getByRole('heading', { name: 'Conserje' })).toBeInTheDocument()
    expect(rows().find((row) => row.textContent?.includes('Conserje'))).toHaveAttribute('aria-current', 'true')
    expect(within(panel()).queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
  })

  it('un enlace directo abre el detalle', async () => {
    renderView(`/settings/roles?role=${GARDEN_ID}`)
    expect(await within(await screen.findByRole('complementary', { name: 'Detalle del rol' })).findByRole('heading', { name: 'Jardinería' })).toBeInTheDocument()
  })

  it('cerrar el detalle quita el rol de la URL', async () => {
    const user = userEvent.setup()
    renderView(`/settings/roles?role=${GARDEN_ID}`)
    await user.click(await within(await screen.findByRole('complementary', { name: 'Detalle del rol' })).findByRole('button', { name: 'Cerrar detalle' }))
    expect(url()).toBe('/settings/roles')
    expect(screen.getByText('Elige un rol para ver qué puede hacer.')).toBeInTheDocument()
  })

  it('en celular el detalle es una página completa', async () => {
    media.isDesktop = false
    renderView(`/settings/roles?role=${GARDEN_ID}`)
    const dialog = await screen.findByRole('dialog', { name: 'Detalle del rol' })
    expect(within(dialog).getByRole('heading', { name: 'Jardinería' })).toBeInTheDocument()
  })
})

describe('RolesView: búsqueda', () => {
  it('filtra en el cliente por nombre o descripción y lo deja en la URL', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Roles' })

    await user.type(screen.getByRole('searchbox', { name: 'Buscar un rol' }), 'JARDINERIA')

    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toHaveTextContent('Jardinería')
    await waitFor(() => expect(url()).toBe('/settings/roles?q=JARDINERIA'))
  })

  it('al buscar dice cuántos roles se encontraron y sin buscar vuelve a los totales', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Roles' })

    await user.type(screen.getByRole('searchbox', { name: 'Buscar un rol' }), 'jardineria')
    expect(await screen.findByText('1 rol encontrado')).toBeInTheDocument()
    expect(screen.queryByText('5 roles · 3 de sistema · 2 personalizados')).not.toBeInTheDocument()

    await user.clear(screen.getByRole('searchbox', { name: 'Buscar un rol' }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar un rol' }), 'o')
    expect(await screen.findByText(/^[0-9]+ roles encontrados$/)).toBeInTheDocument()

    await user.clear(screen.getByRole('searchbox', { name: 'Buscar un rol' }))
    expect(await screen.findByText('5 roles · 3 de sistema · 2 personalizados')).toBeInTheDocument()
  })

  it('sin resultados lo dice y "Limpiar" vuelve a todos', async () => {
    const user = userEvent.setup()
    renderView('/settings/roles?q=bodega%20de%20helados')

    expect(await screen.findByText('Ningún rol coincide con "bodega de helados"')).toBeInTheDocument()
    expect(screen.getByText('Prueba con otra palabra o mira todos los roles.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpiar' }))

    await waitFor(() => expect(rows()).toHaveLength(5))
    await waitFor(() => expect(url()).toBe('/settings/roles'))
    expect(screen.getByRole('searchbox', { name: 'Buscar un rol' })).toHaveValue('')
  })
})

describe('RolesView: estados de página', () => {
  it('cargando: un esqueleto anunciado, no una pantalla en blanco', async () => {
    roleApi.listRoles.mockReturnValue(new Promise(() => undefined))
    renderView()
    expect(await screen.findByRole('status')).toHaveTextContent('Cargando roles')
  })

  it('error de carga: lo dice con "Reintentar", que vuelve a pedir los roles', async () => {
    const user = userEvent.setup()
    roleApi.listRoles.mockRejectedValueOnce(new ApiError('No pudimos cargar los roles.', null))
    renderView()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos cargar los roles')
    expect(alert).toHaveTextContent('Revisa tu conexión e inténtalo de nuevo.')
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(roleApi.listRoles).toHaveBeenCalledTimes(2)
  })

  it('un rol que no existe: avisa, limpia la URL y "Ver todos" vuelve a la lista', async () => {
    const user = userEvent.setup()
    renderView('/settings/roles?role=99999999-9999-4999-8999-999999999999')

    expect(await screen.findByText('No encontramos ese rol')).toBeInTheDocument()
    await waitFor(() => expect(url()).toBe('/settings/roles'))
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))
    expect(await screen.findByRole('list', { name: 'Roles' })).toBeInTheDocument()
  })

  it('sin roles.read no entra', async () => {
    session.permissions = []
    session.isSuperAdmin = false
    renderWithProviders(
      <Routes>
        <Route path="/settings/roles" element={<RolesView />} />
        <Route path="/403" element={<p>Sin acceso</p>} />
      </Routes>,
      { route: '/settings/roles' },
    )
    expect(await screen.findByText('Sin acceso')).toBeInTheDocument()
    expect(roleApi.listRoles).not.toHaveBeenCalled()
  })

  it('quien no es super administrador no ve eliminados aunque lo ponga en la URL', async () => {
    renderView('/settings/roles?type=deleted')
    await screen.findByRole('list', { name: 'Roles' })
    expect(rows()).toHaveLength(5)
    expect(roleApi.listDeletedRoles).not.toHaveBeenCalled()
  })
})

describe('RolesView: super administrador', () => {
  it('ve el filtro por tipo con sus totales y el botón "Nuevo rol"', async () => {
    renderView('/settings/roles', 'super')

    const filter = await screen.findByRole('group', { name: 'Tipo de rol' })
    await waitFor(() => expect(within(filter).getByRole('button', { name: 'Eliminados, 1' })).toBeInTheDocument())
    expect(within(filter).getByRole('button', { name: 'Todos, 5' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(filter).getByRole('button', { name: 'De sistema, 3' })).toBeInTheDocument()
    expect(within(filter).getByRole('button', { name: 'Personalizados, 2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nuevo rol' })).toBeInTheDocument()
  })

  it('filtra por tipo y lo deja en la URL', async () => {
    const user = userEvent.setup()
    renderView('/settings/roles', 'super')
    const filter = await screen.findByRole('group', { name: 'Tipo de rol' })

    await user.click(within(filter).getByRole('button', { name: /^Personalizados/ }))
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(url()).toBe('/settings/roles?type=custom')

    await user.click(within(filter).getByRole('button', { name: /^De sistema/ }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    await user.click(within(filter).getByRole('button', { name: /^Todos/ }))
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(url()).toBe('/settings/roles')
  })

  it('"Eliminados" muestra los roles eliminados, atenuados, y se pueden restaurar', async () => {
    const user = userEvent.setup()
    renderView('/settings/roles', 'super')
    const filter = await screen.findByRole('group', { name: 'Tipo de rol' })

    await user.click(within(filter).getByRole('button', { name: /^Eliminados/ }))
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toHaveTextContent('Vigilante')
    expect(rows()[0]).toHaveTextContent('Eliminado')
    expect(url()).toBe('/settings/roles?type=deleted')

    await user.click(rows()[0])
    expect(within(panel()).getByText('Eliminado el 2 de diciembre')).toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Restaurar' }))

    await waitFor(() => expect(roleApi.restoreRole).toHaveBeenCalledWith(GUARD_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Vigilante volvió a la lista.'))
    // El rol queda elegido, en la lista de roles activos.
    await waitFor(() => expect(url()).toBe(`/settings/roles?role=${GUARD_ID}`))
  })

  it('sin roles eliminados lo dice en vez de dejar la lista vacía', async () => {
    const user = userEvent.setup()
    roleApi.listDeletedRoles.mockResolvedValue([])
    renderView('/settings/roles', 'super')
    await user.click(within(await screen.findByRole('group', { name: 'Tipo de rol' })).getByRole('button', { name: /^Eliminados/ }))

    expect(await screen.findByText('No hay roles eliminados')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))
    await waitFor(() => expect(rows()).toHaveLength(5))
  })

  it('si los eliminados no cargan, "Reintentar" los pide otra vez', async () => {
    const user = userEvent.setup()
    roleApi.listDeletedRoles.mockRejectedValueOnce(new ApiError('No pudimos cargar los roles eliminados.', null))
    renderView('/settings/roles?type=deleted', 'super')

    const alert = await screen.findByRole('alert')
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(rows()).toHaveLength(1))
  })

  it('un enlace directo a un rol eliminado abre su panel con "Restaurar"', async () => {
    renderView(`/settings/roles?role=${GUARD_ID}`, 'super')
    expect(await within(await screen.findByRole('complementary', { name: 'Detalle del rol' })).findByRole('button', { name: 'Restaurar' })).toBeInTheDocument()
  })

  it('elegir otro tipo quita el rol elegido de la URL', async () => {
    const user = userEvent.setup()
    renderView(`/settings/roles?role=${GARDEN_ID}`, 'super')
    await screen.findByRole('complementary', { name: 'Detalle del rol' })
    await user.click(within(screen.getByRole('group', { name: 'Tipo de rol' })).getByRole('button', { name: /^De sistema/ }))
    expect(url()).toBe('/settings/roles?type=system')
  })
})

describe('RolesView: formulario en la URL', () => {
  it('"Nuevo rol" abre el formulario con ?new=1; crear selecciona el rol nuevo y avisa', async () => {
    const user = userEvent.setup()
    const created = makeRole({ id: CREATED_ID, name: 'Nuevo rol de prueba' })
    roleApi.createRole.mockResolvedValue(created)
    renderView('/settings/roles', 'super')
    await screen.findByRole('list', { name: 'Roles' })
    // Después de crear, el servidor ya trae el rol nuevo en la lista.
    roleApi.listRoles.mockResolvedValue([...ACTIVE_ROLES, created])

    await user.click(screen.getByRole('button', { name: 'Nuevo rol' }))
    expect(url()).toBe('/settings/roles?new=1')
    const dialog = await screen.findByRole('dialog', { name: 'Nuevo rol' })
    await within(dialog).findByRole('navigation', { name: 'Áreas de permisos' })

    await user.type(within(dialog).getByLabelText('Nombre'), 'Nuevo rol de prueba')
    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))

    await waitFor(() => expect(roleApi.createRole).toHaveBeenCalledWith({ name: 'Nuevo rol de prueba', permissionIds: [] }))
    await waitFor(() => expect(url()).toBe(`/settings/roles?role=${CREATED_ID}`))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo rol' })).not.toBeInTheDocument())
    // La lista se refrescó para incluir el rol nuevo.
    await waitFor(() => expect(roleApi.listRoles.mock.calls.length).toBeGreaterThan(1))
  })

  it('cancelar un formulario sin cambios vuelve a la lista', async () => {
    const user = userEvent.setup()
    renderView('/settings/roles?new=1', 'super')
    const dialog = await screen.findByRole('dialog', { name: 'Nuevo rol' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(url()).toBe('/settings/roles'))
  })

  it('?edit=<id> abre el formulario con los datos del rol', async () => {
    renderView(`/settings/roles?edit=${GARDEN_ID}`, 'super')
    const dialog = await screen.findByRole('dialog', { name: 'Editar rol' })
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Jardinería')
  })

  it('"Editar" desde el panel abre el formulario y al guardar vuelve con el rol elegido', async () => {
    const user = userEvent.setup()
    renderView(`/settings/roles?role=${STORAGE_ID}`, 'super')
    await user.click(await within(await screen.findByRole('complementary', { name: 'Detalle del rol' })).findByRole('button', { name: 'Editar' }))
    expect(url()).toBe(`/settings/roles?role=${STORAGE_ID}&edit=${STORAGE_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Editar rol' })
    await within(dialog).findByRole('navigation', { name: 'Áreas de permisos' })
    await user.type(within(dialog).getByLabelText('Nombre'), ' 2')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(roleApi.updateRole).toHaveBeenCalledWith(STORAGE_ID, { name: 'Bodega 2', description: STORAGE_ROLE.description }))
    await waitFor(() => expect(url()).toBe(`/settings/roles?role=${STORAGE_ID}`))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar rol' })).not.toBeInTheDocument())
  })

  it('"Duplicar" abre el formulario de nuevo rol partiendo de ese rol (?from=)', async () => {
    const user = userEvent.setup()
    renderView(`/settings/roles?role=${CONCIERGE_ID}`, 'super')
    await user.click(await within(await screen.findByRole('complementary', { name: 'Detalle del rol' })).findByRole('button', { name: 'Duplicar como rol nuevo' }))
    expect(url()).toBe(`/settings/roles?role=${CONCIERGE_ID}&from=${CONCIERGE_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Nuevo rol' })
    await within(dialog).findByRole('navigation', { name: 'Áreas de permisos' })
    expect(within(dialog).getByLabelText('Partir de')).toHaveValue(CONCIERGE_ID)
    expect(within(dialog).getByText('4 permisos elegidos')).toBeInTheDocument()
  })

  it('?from= con un rol que no existe avisa y no abre nada', async () => {
    renderView('/settings/roles?from=99999999-9999-4999-8999-999999999999', 'super')
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos el rol que querías duplicar.'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // `updateParams` corre en el mismo efecto que el aviso, pero el cambio de ruta llega un render después.
    await waitFor(() => expect(url()).toBe('/settings/roles'))
  })

  it('?edit= a un rol de sistema o inexistente avisa y se limpia', async () => {
    const { unmount } = renderView(`/settings/roles?edit=${CONCIERGE_ID}`, 'super')
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('Los roles de sistema no se modifican.'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    unmount()

    renderView('/settings/roles?edit=99999999-9999-4999-8999-999999999999', 'super')
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos ese rol.'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('quien no es super administrador no abre formularios: ?new, ?edit y ?from se limpian', async () => {
    renderView(`/settings/roles?new=1&edit=${GARDEN_ID}&from=${CONCIERGE_ID}`)
    await screen.findByRole('list', { name: 'Roles' })
    await waitFor(() => expect(url()).toBe('/settings/roles'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('RolesView: eliminar', () => {
  function renderDeleteToast(): ReactNode {
    const render = toastMock.success.mock.calls.at(-1)?.[0] as (props: { closeToast: () => void }) => ReactNode
    return render({ closeToast: vi.fn() })
  }

  it('un rol sin uso se elimina con dos toques, queda en Eliminados y el aviso permite deshacer', async () => {
    const user = userEvent.setup()
    renderView(`/settings/roles?role=${STORAGE_ID}`, 'super')
    const view = within(await screen.findByRole('complementary', { name: 'Detalle del rol' }))

    await user.click(await view.findByRole('button', { name: 'Eliminar' }))
    await user.click(view.getByRole('button', { name: 'Toca de nuevo para eliminar' }))

    await waitFor(() => expect(roleApi.deleteRole).toHaveBeenCalledWith(STORAGE_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1))
    // El panel se cierra y la lista se refresca.
    await waitFor(() => expect(url()).toBe('/settings/roles'))
    await waitFor(() => expect(roleApi.listRoles.mock.calls.length).toBeGreaterThan(1))

    render(<>{renderDeleteToast()}</>)
    expect(screen.getByText('Bodega quedó en Eliminados.')).toBeInTheDocument()
    roleApi.restoreRole.mockResolvedValue(STORAGE_ROLE)
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await waitFor(() => expect(roleApi.restoreRole).toHaveBeenCalledWith(STORAGE_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Bodega volvió a la lista.'))
    await waitFor(() => expect(url()).toBe(`/settings/roles?role=${STORAGE_ID}`))
  })

  it('un rol en uso no se puede eliminar: el botón queda apagado y el panel explica el motivo', async () => {
    renderView(`/settings/roles?role=${GARDEN_ID}`, 'super')
    const view = within(await screen.findByRole('complementary', { name: 'Detalle del rol' }))

    expect(await view.findByRole('button', { name: 'Eliminar' })).toBeDisabled()
    expect(view.getByText('No se puede eliminar todavía')).toBeInTheDocument()
    expect(roleApi.deleteRole).not.toHaveBeenCalled()
  })
})

describe('RolesView: lo que ve cada actor de un rol de sistema', () => {
  it('el Administrador ve los permisos de un rol de sistema, sin acciones', async () => {
    renderView(`/settings/roles?role=${ADMIN_ROLE.id}`)
    const view = within(await screen.findByRole('complementary', { name: 'Detalle del rol' }))
    expect(await view.findByText('Los roles de sistema vienen con Vigilia y no se modifican.')).toBeInTheDocument()
    expect(view.getByRole('button', { name: /Portón y accesos/ })).toBeInTheDocument()
    expect(view.queryByRole('button', { name: /Duplicar/ })).not.toBeInTheDocument()
  })

  it('el Super Administrador aparece en la lista con todo lo que puede', async () => {
    renderView()
    await screen.findByRole('list', { name: 'Roles' })
    expect(rows().find((row) => row.textContent?.includes('Super Administrador'))).toHaveTextContent(`Puede ${SUPER_ROLE.permissions.length} de ${PERMISSIONS.length}`)
  })
})
