import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ACTIVE_ROLES, CONCIERGE_ROLE, GARDEN_ROLE, makeRole, PERMISSIONS, STORAGE_ROLE } from '@/test/roleFixtures'
import type { Permission } from '@/types/index'
import type { RolePayload, RoleView } from '@/types/roles'
import { RoleFormSheet, type RoleFormTarget } from './RoleFormSheet'

const roleApi = vi.hoisted(() => ({
  createRole: vi.fn<(payload: RolePayload) => Promise<RoleView>>(),
  updateRole: vi.fn<(id: string, payload: RolePayload) => Promise<RoleView>>(),
  getAvailablePermissions: vi.fn<() => Promise<Permission[]>>(),
  listRoles: vi.fn(),
  listDeletedRoles: vi.fn(),
}))
vi.mock('@/api/RoleAPI', () => roleApi)
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const onClose = vi.fn()
const onSaved = vi.fn()

function renderForm(target: RoleFormTarget) {
  return renderWithProviders(<RoleFormSheet target={target} roles={ACTIVE_ROLES} onClose={onClose} onSaved={onSaved} />)
}

const CREATE: RoleFormTarget = { mode: 'create' }
const SAVED = makeRole({ id: 'b0000000-0000-4000-8000-000000000009', name: 'Bodega nueva' })

async function openDialog(name: string) {
  return screen.findByRole('dialog', { name })
}

/** Espera a que lleguen los permisos (el selector deja de ser el esqueleto). */
async function waitForPermissions(dialog: HTMLElement) {
  await within(dialog).findByRole('navigation', { name: 'Áreas de permisos' })
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  roleApi.getAvailablePermissions.mockResolvedValue(PERMISSIONS)
  roleApi.createRole.mockResolvedValue(SAVED)
  roleApi.updateRole.mockResolvedValue(SAVED)
})

describe('RoleFormSheet: crear', () => {
  it('abre en blanco, con "Partir de", las áreas con su contador y sin los permisos de plataforma', async () => {
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('')
    expect(within(dialog).getByLabelText('Partir de')).toHaveValue('')
    expect(within(dialog).getByRole('option', { name: 'En blanco' })).toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'Conserje' })).toBeInTheDocument()
    expect(within(dialog).getByText('0 permisos elegidos')).toBeInTheDocument()
    expect(within(dialog).queryByText('Cambios sin guardar')).not.toBeInTheDocument()

    const nav = within(dialog).getByRole('navigation', { name: 'Áreas de permisos' })
    expect(within(nav).getByRole('button', { name: /Portón y accesos/ })).toHaveTextContent('0 de 1')
    expect(within(nav).getByRole('button', { name: /Visitas/ })).toHaveTextContent('0 de 3')
    expect(within(nav).getByRole('button', { name: /Técnico/ })).toHaveTextContent('0 de 2') // sin platform.manage-hubs
    // Un área sin permisos (Registros, en estos datos) no se ofrece.
    expect(within(nav).queryByRole('button', { name: /Registros/ })).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Instalar y gestionar citófonos')).not.toBeInTheDocument()
  })

  it('el nombre es obligatorio: no envía y lo dice junto al campo', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))

    expect(await within(dialog).findByText('Escribe el nombre del rol.')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true')
    expect(roleApi.createRole).not.toHaveBeenCalled()
  })

  it('elige permisos en una área, ve el contador y los envía todos en una sola llamada', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Nombre'), '  Bodega nueva ')
    await user.click(within(within(dialog).getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Visitas/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Ver las visitas/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Crear una visita/ }))

    expect(within(dialog).getByText('2 permisos elegidos')).toBeInTheDocument()
    expect(within(dialog).getByText('Cambios sin guardar')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))

    await waitFor(() => expect(roleApi.createRole).toHaveBeenCalledTimes(1))
    expect(roleApi.createRole).toHaveBeenCalledWith({ name: 'Bodega nueva', permissionIds: ['perm-visits.create', 'perm-visits.read'] })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED, 'create'))
    expect(toastMock.success).toHaveBeenCalledWith('Rol creado. Existe en todos los condominios.')
  })

  it('"Todo el área" marca y desmarca el área completa', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.click(within(within(dialog).getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Visitas/ }))
    const all = within(dialog).getByRole('switch', { name: 'Todo el área Visitas' })
    expect(all).toHaveAttribute('aria-checked', 'false')

    await user.click(all)
    expect(all).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByText('3 permisos elegidos')).toBeInTheDocument()
    expect(within(dialog).getAllByRole('checkbox').every((box) => (box as HTMLInputElement).checked)).toBe(true)

    await user.click(all)
    expect(within(dialog).getByText('0 permisos elegidos')).toBeInTheDocument()
  })

  it('marcar y desmarcar lo mismo deja el formulario sin cambios', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    const box = within(dialog).getByRole('checkbox', { name: /Abrir el portón o la puerta a mano/ })
    await user.click(box)
    expect(within(dialog).getByText('Cambios sin guardar')).toBeInTheDocument()
    await user.click(box)
    expect(within(dialog).queryByText('Cambios sin guardar')).not.toBeInTheDocument()
  })

  it('el buscador mira todas las áreas y deja marcar desde los resultados', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByRole('searchbox', { name: 'Buscar un permiso' }), 'EN VIVO')

    const results = within(dialog).getByRole('region', { name: 'Cámaras' })
    await user.click(within(results).getByRole('checkbox', { name: /Ver las cámaras en vivo/ }))
    expect(within(dialog).getByText('1 permiso elegido')).toBeInTheDocument()

    await user.clear(within(dialog).getByRole('searchbox', { name: 'Buscar un permiso' }))
    await user.type(within(dialog).getByRole('searchbox', { name: 'Buscar un permiso' }), 'bodega de helados')
    expect(within(dialog).getByText('Ningún permiso coincide con "bodega de helados".')).toBeInTheDocument()
  })

  it('el área Técnico avisa en ámbar, sin bloquear', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.click(within(within(dialog).getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Técnico/ }))
    expect(within(dialog).getByText('Estos permisos dan acceso a la infraestructura. Entrégalos solo a personal técnico.')).toBeInTheDocument()
    // El permiso que el catálogo no conoce se ofrece con su descripción.
    await user.click(within(dialog).getByRole('checkbox', { name: /Exportar las facturas del mes/ }))
    expect(within(dialog).getByText('1 permiso elegido')).toBeInTheDocument()
  })

  it('"Partir de" otro rol marca sus permisos (sin los de plataforma)', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.selectOptions(within(dialog).getByLabelText('Partir de'), 'Super Administrador')
    expect(within(dialog).getByText('12 permisos elegidos')).toBeInTheDocument() // 13 menos platform.manage-hubs

    await user.selectOptions(within(dialog).getByLabelText('Partir de'), 'Conserje')
    expect(within(dialog).getByText('4 permisos elegidos')).toBeInTheDocument()

    await user.selectOptions(within(dialog).getByLabelText('Partir de'), 'En blanco')
    expect(within(dialog).getByText('0 permisos elegidos')).toBeInTheDocument()
  })

  it('duplicar: viene elegido el rol de origen, con sus permisos y sin su nombre', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create', base: CONCIERGE_ROLE })
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    expect(within(dialog).getByLabelText('Partir de')).toHaveValue(CONCIERGE_ROLE.id)
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('')
    expect(within(dialog).getByText('4 permisos elegidos')).toBeInTheDocument()
    // Sin tocar nada no hay cambios que perder.
    expect(within(dialog).queryByText('Cambios sin guardar')).not.toBeInTheDocument()

    await user.type(within(dialog).getByLabelText('Nombre'), 'Conserje de noche')
    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))
    await waitFor(() => expect(roleApi.createRole).toHaveBeenCalledTimes(1))
    expect(roleApi.createRole.mock.calls[0][0]).toEqual({
      name: 'Conserje de noche',
      permissionIds: CONCIERGE_ROLE.permissions.map((permission) => permission.id).sort(),
    })
  })
})

describe('RoleFormSheet: editar', () => {
  it('abre con los datos del rol, sin "Partir de", y guarda solo el nombre sin mandar los permisos', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')
    await waitForPermissions(dialog)

    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Jardinería')
    expect(within(dialog).getByLabelText('Descripción')).toHaveValue(GARDEN_ROLE.description)
    expect(within(dialog).queryByLabelText('Partir de')).not.toBeInTheDocument()
    expect(within(dialog).getByText('3 permisos elegidos')).toBeInTheDocument()

    await user.clear(within(dialog).getByLabelText('Nombre'))
    await user.type(within(dialog).getByLabelText('Nombre'), 'Jardinería y riego')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(roleApi.updateRole).toHaveBeenCalledTimes(1))
    expect(roleApi.updateRole).toHaveBeenCalledWith(GARDEN_ROLE.id, { name: 'Jardinería y riego', description: GARDEN_ROLE.description })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED, 'edit'))
    expect(toastMock.success).toHaveBeenCalledWith('Rol guardado. Los cambios valen en todos los condominios.')
  })

  it('al cambiar los permisos los manda todos, junto con el nombre, en una sola llamada', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: STORAGE_ROLE })
    const dialog = await openDialog('Editar rol')
    await waitForPermissions(dialog)

    await user.click(within(within(dialog).getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Vehículos/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Ver los vehículos/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(roleApi.updateRole).toHaveBeenCalledTimes(1))
    expect(roleApi.updateRole).toHaveBeenCalledWith(STORAGE_ROLE.id, {
      name: 'Bodega',
      description: STORAGE_ROLE.description,
      permissionIds: ['perm-vehicles.read', 'perm-visits.read'],
    })
    expect(roleApi.createRole).not.toHaveBeenCalled()
  })
})

describe('RoleFormSheet: errores', () => {
  it('nombre repetido: el error queda en el campo y la hoja sigue abierta con lo escrito', async () => {
    const user = userEvent.setup()
    roleApi.createRole.mockRejectedValue(new ApiError('Ya existe un rol con ese nombre.', 400))
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Nombre'), 'Conserje')
    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))

    expect(await within(dialog).findByText('Ya existe un rol con ese nombre.')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Conserje')
    expect(within(dialog).getByLabelText('Nombre')).toHaveAttribute('aria-invalid', 'true')
    expect(onSaved).not.toHaveBeenCalled()
    expect(within(dialog).queryByText('No pudimos guardar el rol')).not.toBeInTheDocument()
  })

  it('otro error: avisa en el formulario, conserva los cambios y se puede reintentar', async () => {
    const user = userEvent.setup()
    roleApi.createRole.mockRejectedValueOnce(new ApiError('No pudimos crear el rol.', null))
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Nombre'), 'Bodega nueva')
    await user.click(within(dialog).getByRole('checkbox', { name: /Abrir el portón o la puerta a mano/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos guardar el rol')
    expect(alert).toHaveTextContent('Tus cambios siguen en el formulario.')
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Bodega nueva')
    expect(within(dialog).getByText('1 permiso elegido')).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(roleApi.createRole).toHaveBeenCalledTimes(2)
  })

  it('un 403 del servidor se muestra con su mensaje', async () => {
    const user = userEvent.setup()
    roleApi.createRole.mockRejectedValue(new ApiError('Solo la plataforma (super-admin) puede crear roles', 403))
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Nombre'), 'Bodega nueva')
    await user.click(within(dialog).getByRole('button', { name: 'Crear rol' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Solo la plataforma (super-admin) puede crear roles')
  })

  it('un 403 por no poder cambiar permisos explica qué falta y no pide "intentar de nuevo"', async () => {
    const user = userEvent.setup()
    roleApi.updateRole.mockRejectedValue(
      new ApiError('No tienes el permiso para cambiar los permisos de un rol, así que no se guardó nada. Pídeselo a quien administra la plataforma.', 403),
    )
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Nombre'), ' y aseo')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('No tienes el permiso para cambiar los permisos de un rol')
    expect(alert).toHaveTextContent('Tus cambios siguen en el formulario.')
    expect(alert).not.toHaveTextContent('Inténtalo de nuevo')
  })

  it('un permiso de plataforma no se ofrece aunque lo delaten solo el módulo o las mayúsculas', async () => {
    roleApi.getAvailablePermissions.mockResolvedValue([
      ...PERMISSIONS,
      { id: 'x1', name: 'hubs.manage', description: 'Gestionar hubs', module: 'platform', action: 'manage' },
      { id: 'x2', name: 'Platform.extra', description: 'Algo de plataforma', module: 'extra', action: 'x' },
    ])
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')
    await waitForPermissions(dialog)
    const nav = within(dialog).getByRole('navigation', { name: 'Áreas de permisos' })
    // Técnico solo trae los permisos que el catálogo no conoce y no son de plataforma.
    expect(within(nav).getByRole('button', { name: /Técnico/ })).toHaveTextContent('0 de 2')
    expect(within(dialog).queryByText(/Gestionar hubs|Algo de plataforma/)).toBeNull()
  })
})

describe('RoleFormSheet: permisos no cargados', () => {
  it('mientras llegan muestra un esqueleto y no deja crear un rol vacío por descuido', async () => {
    roleApi.getAvailablePermissions.mockReturnValue(new Promise(() => undefined))
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')

    expect(within(dialog).getByRole('status')).toHaveTextContent('Cargando los permisos')
    expect(within(dialog).getByRole('button', { name: 'Crear rol' })).toBeDisabled()
    // El nombre y la descripción ya se pueden escribir.
    expect(within(dialog).getByLabelText('Nombre')).toBeEnabled()
  })

  it('si fallan, lo dice con "Reintentar"; al reintentar aparecen', async () => {
    const user = userEvent.setup()
    roleApi.getAvailablePermissions.mockRejectedValueOnce(new ApiError('No pudimos cargar los permisos.', null))
    renderForm(CREATE)
    const dialog = await openDialog('Nuevo rol')

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No pudimos cargar los permisos')
    await user.click(within(dialog).getByRole('button', { name: 'Reintentar' }))
    await waitForPermissions(dialog)
    expect(roleApi.getAvailablePermissions).toHaveBeenCalledTimes(2)
  })

  it('al editar, aunque los permisos fallen se puede guardar el nombre', async () => {
    const user = userEvent.setup()
    roleApi.getAvailablePermissions.mockRejectedValue(new ApiError('No pudimos cargar los permisos.', null))
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')
    await within(dialog).findByRole('alert')

    await user.type(within(dialog).getByLabelText('Nombre'), ' 2')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(roleApi.updateRole).toHaveBeenCalledTimes(1))
    expect('permissionIds' in roleApi.updateRole.mock.calls[0][1]).toBe(false)
  })
})

describe('RoleFormSheet: cambios sin guardar', () => {
  it('sin cambios, Cancelar cierra de inmediato', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')
    await waitForPermissions(dialog)

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('con cambios, pregunta; "Seguir editando" conserva todo y "Salir sin guardar" cierra', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Nombre'), ' nuevo')
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    const question = await screen.findByRole('alertdialog', { name: '¿Salir sin guardar?' })
    expect(question).toHaveTextContent('Hay cambios sin guardar en Jardinería.')
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(question).getByRole('button', { name: 'Seguir editando' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Jardinería nuevo')

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('la tecla Escape también pregunta si hay cambios', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')
    await waitForPermissions(dialog)

    await user.type(within(dialog).getByLabelText('Descripción'), '!')
    fireEvent.keyDown(within(dialog).getByLabelText('Descripción'), { key: 'Escape' })

    expect(await screen.findByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('RoleFormSheet: celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('las áreas son un acordeón con su contador y las casillas aparecen al abrir', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: GARDEN_ROLE })
    const dialog = await openDialog('Editar rol')

    const gate = await within(dialog).findByRole('button', { name: /Portón y accesos/ })
    expect(gate).toHaveAttribute('aria-expanded', 'false')
    expect(gate).toHaveTextContent('1 de 1')
    expect(within(dialog).getByText('3 elegidos')).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()

    const visits = within(dialog).getByRole('button', { name: /Visitas/ })
    await user.click(visits)
    expect(visits).toHaveAttribute('aria-expanded', 'true')
    await user.click(within(dialog).getByRole('checkbox', { name: /Crear una visita/ }))
    expect(within(dialog).getByText('4 elegidos')).toBeInTheDocument()
    expect(within(dialog).getByText('Cambios sin guardar')).toBeInTheDocument()
  })

  it('el buscador también encuentra permisos de áreas cerradas', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', role: STORAGE_ROLE })
    const dialog = await openDialog('Editar rol')

    await user.type(await within(dialog).findByRole('searchbox', { name: 'Buscar un permiso' }), 'vehículos')
    await user.click(within(dialog).getByRole('checkbox', { name: /Ver los vehículos/ }))
    expect(within(dialog).getByText('2 elegidos')).toBeInTheDocument()
  })
})
