import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RoleInUseError } from '@/api/RoleAPI'
import { collectPermissions, groupPermissions } from '@/helpers/permissionCatalog'
import { useRoleActions } from '@/hooks/useRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import {
  ACTIVE_ROLES,
  ADMIN_ROLE,
  CONCIERGE_ROLE,
  GARDEN_ROLE,
  GUARD_ROLE,
  PERMISSION_TOTAL,
  STORAGE_ROLE,
  SUPER_ROLE,
} from '@/test/roleFixtures'
import type { DeletedRoleView, RoleView } from '@/types/roles'
import { RolePanel } from './RolePanel'

const roleApi = vi.hoisted(() => ({
  deleteRole: vi.fn<(id: string) => Promise<void>>(),
  restoreRole: vi.fn<(id: string) => Promise<RoleView>>(),
  listRoles: vi.fn(),
  listDeletedRoles: vi.fn(),
  getAvailablePermissions: vi.fn(),
}))
vi.mock('@/api/RoleAPI', async () => {
  const actual = await vi.importActual<typeof import('@/api/RoleAPI')>('@/api/RoleAPI')
  return { ...actual, ...roleApi }
})
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const GROUPS = groupPermissions(collectPermissions(ACTIVE_ROLES))
const callbacks = {
  onClose: vi.fn(),
  onEdit: vi.fn(),
  onDuplicate: vi.fn(),
  onDeleted: vi.fn(),
  onRestored: vi.fn(),
  onInUse: vi.fn(),
  onError: vi.fn(),
}

interface HarnessProps {
  role: RoleView | DeletedRoleView
  canManage: boolean
  canOpenUsers?: boolean
  canOpenCameras?: boolean
}

function Harness({ role, canManage, canOpenUsers = true, canOpenCameras = true }: HarnessProps) {
  const actions = useRoleActions({
    onDeleted: callbacks.onDeleted,
    onRestored: callbacks.onRestored,
    onInUse: callbacks.onInUse,
    onError: callbacks.onError,
  })
  return (
    <RolePanel
      role={role}
      groups={GROUPS}
      total={PERMISSION_TOTAL}
      canManage={canManage}
      canOpenUsers={canOpenUsers}
      canOpenCameras={canOpenCameras}
      actions={actions}
      onClose={callbacks.onClose}
      onEdit={callbacks.onEdit}
      onDuplicate={callbacks.onDuplicate}
    />
  )
}

function renderPanel(props: HarnessProps) {
  return renderWithProviders(<Harness {...props} />)
}

const panel = () => screen.getByRole('complementary', { name: 'Detalle del rol' })

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  roleApi.deleteRole.mockResolvedValue(undefined)
  roleApi.restoreRole.mockResolvedValue(STORAGE_ROLE)
  roleApi.listRoles.mockResolvedValue(ACTIVE_ROLES)
  roleApi.listDeletedRoles.mockResolvedValue([])
})

describe('RolePanel: cabecera y datos', () => {
  it('dice cuánto puede hacer el rol, a cuántas personas y cámaras alcanza', () => {
    renderPanel({ role: CONCIERGE_ROLE, canManage: false })

    const view = within(panel())
    expect(view.getByRole('heading', { name: 'Conserje' })).toBeInTheDocument()
    expect(view.getByText('De sistema')).toBeInTheDocument()
    expect(view.getByText('Atiende la portería: visitas, vehículos y el portón.')).toBeInTheDocument()
    expect(view.getByText('4')).toBeInTheDocument() // Puede 4
    expect(view.getByText(`de ${PERMISSION_TOTAL} cosas`, { exact: false })).toBeInTheDocument()
    expect(view.getByText('personas con este rol')).toBeInTheDocument()
    expect(view.getByText('12')).toBeInTheDocument()
    expect(view.getByText('9 de 14')).toBeInTheDocument()
    expect(view.getByText('cámaras que puede ver')).toBeInTheDocument()
    expect(view.getByText('Una barra por área: cuánto de cada una puede hacer')).toBeInTheDocument()
  })

  it('"Ver personas" lleva a Usuarios filtrado por el rol, si quien mira puede abrir Usuarios', () => {
    const { unmount } = renderPanel({ role: CONCIERGE_ROLE, canManage: false })
    expect(within(panel()).getByRole('link', { name: 'Ver personas →' })).toHaveAttribute('href', `/settings/users?role=${CONCIERGE_ROLE.id}`)
    unmount()

    renderPanel({ role: CONCIERGE_ROLE, canManage: false, canOpenUsers: false })
    expect(within(panel()).queryByRole('link', { name: /Ver personas/ })).not.toBeInTheDocument()
  })

  it('sin cámaras en el alcance no inventa un "0 de 0"', () => {
    renderPanel({ role: { ...GARDEN_ROLE, cameraCount: 0, cameraTotal: 0 }, canManage: false })
    expect(within(panel()).getByText('Ninguna')).toBeInTheDocument()
    expect(within(panel()).getByText('cámaras registradas')).toBeInTheDocument()
  })

  it('un rol de sistema avisa que no se modifica; uno personalizado, que existe en todos los condominios', () => {
    const { unmount } = renderPanel({ role: ADMIN_ROLE, canManage: false })
    expect(within(panel()).getByText('Los roles de sistema vienen con Vigilia y no se modifican.')).toBeInTheDocument()
    unmount()

    renderPanel({ role: GARDEN_ROLE, canManage: false })
    expect(within(panel()).getByText('Este rol existe en todos los condominios.')).toBeInTheDocument()
    expect(within(panel()).getByText('Personalizado')).toBeInTheDocument()
  })

  it('cerrar con la equis de la cabecera', async () => {
    const user = userEvent.setup()
    renderPanel({ role: CONCIERGE_ROLE, canManage: false })
    await user.click(within(panel()).getByRole('button', { name: 'Cerrar detalle' }))
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('RolePanel: lo que puede hacer', () => {
  it('cada área se despliega con un botón y dice cuántas cosas del área puede', async () => {
    const user = userEvent.setup()
    renderPanel({ role: CONCIERGE_ROLE, canManage: false })

    const view = within(panel())
    const gate = view.getByRole('button', { name: /Portón y accesos/ })
    const visits = view.getByRole('button', { name: /^Visitas/ })
    // Parte abierta la primera área en la que el rol puede algo.
    expect(gate).toHaveAttribute('aria-expanded', 'true')
    expect(visits).toHaveAttribute('aria-expanded', 'false')
    expect(visits).toHaveTextContent('2 de 3')

    await user.click(visits)
    expect(visits).toHaveAttribute('aria-expanded', 'true')
    const list = view.getByRole('list', { name: 'Visitas' })
    expect(within(list).getByText('Registrar la entrada de una visita')).toBeInTheDocument()

    await user.click(visits)
    expect(visits).toHaveAttribute('aria-expanded', 'false')
    expect(view.queryByRole('list', { name: 'Visitas' })).not.toBeInTheDocument()
  })

  it('distingue lo que tiene de lo que no, también para lectores de pantalla', async () => {
    const user = userEvent.setup()
    renderPanel({ role: CONCIERGE_ROLE, canManage: false })
    await user.click(within(panel()).getByRole('button', { name: /^Visitas/ }))

    const list = within(panel()).getByRole('list', { name: 'Visitas' })
    expect(within(list).getByText('Registrar la entrada de una visita').closest('li')).toHaveTextContent('Puede: Registrar la entrada de una visita')
    expect(within(list).getByText('Crear una visita').closest('li')).toHaveTextContent('No puede: Crear una visita')
  })

  it('el permiso que el catálogo no conoce aparece en Técnico con su descripción', async () => {
    const user = userEvent.setup()
    renderPanel({ role: SUPER_ROLE, canManage: false })
    await user.click(within(panel()).getByRole('button', { name: /^Técnico/ }))
    expect(within(panel()).getByText('Exportar las facturas del mes')).toBeInTheDocument()
  })

  it('el Super Administrador puede todo', () => {
    renderPanel({ role: SUPER_ROLE, canManage: false })
    expect(within(panel()).getByText(`de ${PERMISSION_TOTAL} cosas`, { exact: false })).toBeInTheDocument()
    expect(within(panel()).getByText(String(PERMISSION_TOTAL), { selector: 'b' })).toBeInTheDocument()
  })
})

describe('RolePanel: acciones según quien mira y el tipo de rol', () => {
  it('quien no es super administrador no ve ninguna acción', () => {
    renderPanel({ role: GARDEN_ROLE, canManage: false })
    for (const name of ['Eliminar', 'Duplicar', 'Editar', 'Restaurar', 'Duplicar como rol nuevo']) {
      expect(within(panel()).queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it('rol de sistema: solo "Duplicar como rol nuevo", junto al aviso del pie', async () => {
    const user = userEvent.setup()
    renderPanel({ role: CONCIERGE_ROLE, canManage: true })

    const view = within(panel())
    expect(view.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    expect(view.queryByRole('button', { name: /Eliminar/ })).not.toBeInTheDocument()
    await user.click(view.getByRole('button', { name: 'Duplicar como rol nuevo' }))
    expect(callbacks.onDuplicate).toHaveBeenCalledWith(CONCIERGE_ROLE)
  })

  it('rol personalizado: Eliminar, Duplicar y Editar', async () => {
    const user = userEvent.setup()
    renderPanel({ role: STORAGE_ROLE, canManage: true })

    const view = within(panel())
    await user.click(view.getByRole('button', { name: 'Editar' }))
    expect(callbacks.onEdit).toHaveBeenCalledWith(STORAGE_ROLE)
    await user.click(view.getByRole('button', { name: 'Duplicar' }))
    expect(callbacks.onDuplicate).toHaveBeenCalledWith(STORAGE_ROLE)
    expect(view.queryByText('No se puede eliminar todavía')).not.toBeInTheDocument()
  })

  it('eliminar pide un segundo toque y llama al servidor', async () => {
    const user = userEvent.setup()
    renderPanel({ role: STORAGE_ROLE, canManage: true })

    const remove = within(panel()).getByRole('button', { name: 'Eliminar' })
    await user.click(remove)
    expect(roleApi.deleteRole).not.toHaveBeenCalled()
    await user.click(within(panel()).getByRole('button', { name: 'Toca de nuevo para eliminar' }))
    await waitFor(() => expect(roleApi.deleteRole).toHaveBeenCalledWith(STORAGE_ROLE.id))
    await waitFor(() => expect(callbacks.onDeleted).toHaveBeenCalledWith(STORAGE_ROLE))
  })

  it('si lo tienen personas o lo usan cámaras, Eliminar queda apagado y el panel explica por qué, con caminos para resolverlo', () => {
    renderPanel({ role: GARDEN_ROLE, canManage: true })

    const view = within(panel())
    expect(view.getByRole('button', { name: 'Eliminar' })).toBeDisabled()
    expect(view.getByText('No se puede eliminar todavía')).toBeInTheDocument()
    expect(
      view.getByText('Lo tienen 3 personas y lo usan 2 cámaras. Cámbiales el rol y quítalo de esas cámaras antes de eliminarlo.'),
    ).toBeInTheDocument()
    expect(view.getAllByRole('link', { name: /Ver personas/ }).some((link) => link.getAttribute('href') === `/settings/users?role=${GARDEN_ROLE.id}`)).toBe(true)
    expect(view.getByRole('link', { name: 'Ver cámaras' })).toHaveAttribute('href', '/settings/cameras')
  })

  it('el aviso de bloqueo solo ofrece los enlaces a lo que quien mira puede abrir', () => {
    renderPanel({ role: GARDEN_ROLE, canManage: true, canOpenUsers: false, canOpenCameras: false })
    expect(within(panel()).queryByRole('link', { name: 'Ver cámaras' })).not.toBeInTheDocument()
    expect(within(panel()).queryByRole('link', { name: /Ver personas/ })).not.toBeInTheDocument()
  })

  it('si el servidor responde 409 al eliminar, avisa con su mensaje (los conteos pudieron cambiar)', async () => {
    const user = userEvent.setup()
    roleApi.deleteRole.mockRejectedValue(new RoleInUseError('Lo tiene 1 persona. Cámbiale el rol antes de eliminarlo.', 1, 0))
    renderPanel({ role: STORAGE_ROLE, canManage: true })

    await user.click(within(panel()).getByRole('button', { name: 'Eliminar' }))
    await user.click(within(panel()).getByRole('button', { name: 'Toca de nuevo para eliminar' }))

    await waitFor(() => expect(callbacks.onInUse).toHaveBeenCalledTimes(1))
    expect(callbacks.onInUse.mock.calls[0][0]).toMatchObject({ userCount: 1, cameraCount: 0, message: 'Lo tiene 1 persona. Cámbiale el rol antes de eliminarlo.' })
    expect(callbacks.onDeleted).not.toHaveBeenCalled()
  })

  it('rol eliminado: dice cuándo y quién, y ofrece Restaurar', async () => {
    const user = userEvent.setup()
    renderPanel({ role: GUARD_ROLE, canManage: true })

    const view = within(panel())
    expect(view.getByText('Eliminado el 2 de diciembre')).toBeInTheDocument()
    expect(view.getByText('Por Benjamín Muñoz. Se puede restaurar cuando quieras.')).toBeInTheDocument()
    expect(view.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    expect(view.queryByRole('button', { name: /Eliminar/ })).not.toBeInTheDocument()

    await user.click(view.getByRole('button', { name: 'Restaurar' }))
    await waitFor(() => expect(roleApi.restoreRole).toHaveBeenCalledWith(GUARD_ROLE.id))
    await waitFor(() => expect(callbacks.onRestored).toHaveBeenCalledWith(STORAGE_ROLE))
  })

  it('restaurar con nombre repetido (409) muestra el mensaje del servidor', async () => {
    const user = userEvent.setup()
    roleApi.restoreRole.mockRejectedValue(
      Object.assign(new Error('Ya existe un rol con ese nombre. Cámbiale el nombre al otro rol antes de restaurar este.'), { status: 409 }),
    )
    renderPanel({ role: GUARD_ROLE, canManage: true })

    await user.click(within(panel()).getByRole('button', { name: 'Restaurar' }))
    await waitFor(() => expect(callbacks.onError).toHaveBeenCalledWith('Ya existe un rol con ese nombre. Cámbiale el nombre al otro rol antes de restaurar este.'))
  })

  it('restaurar un rol que aún tienen personas o cámaras (409 con conteos) lo explica en el panel', async () => {
    const user = userEvent.setup()
    const message = 'No se puede restaurar el rol: aún lo tienen 2 personas y lo usa 1 cámara. Quita esas asignaciones antes de restaurarlo.'
    roleApi.restoreRole.mockRejectedValue(new RoleInUseError(message, 2, 1))
    renderPanel({ role: GUARD_ROLE, canManage: true })

    await user.click(within(panel()).getByRole('button', { name: 'Restaurar' }))
    const notice = await within(panel()).findByText('No se puede restaurar todavía')
    expect(notice.closest('div')).toHaveTextContent(message)
    expect(within(panel()).getByRole('link', { name: /Ver personas/ })).toHaveAttribute('href', `/settings/users?role=${encodeURIComponent(GUARD_ROLE.id)}`)
    expect(within(panel()).getByRole('link', { name: /Ver cámaras/ })).toBeInTheDocument()
    expect(callbacks.onError).toHaveBeenCalledWith(message)
    expect(callbacks.onRestored).not.toHaveBeenCalled()
  })

  it('el aviso de nombre repetido al restaurar no se confunde con "en uso"', async () => {
    const user = userEvent.setup()
    roleApi.restoreRole.mockRejectedValue(Object.assign(new Error('Ya existe un rol con ese nombre.'), { status: 409 }))
    renderPanel({ role: GUARD_ROLE, canManage: true })

    await user.click(within(panel()).getByRole('button', { name: 'Restaurar' }))
    await waitFor(() => expect(callbacks.onError).toHaveBeenCalled())
    expect(within(panel()).queryByText('No se puede restaurar todavía')).not.toBeInTheDocument()
  })
})

describe('RolePanel: celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('es una página completa con "Volver" y las acciones en una barra', async () => {
    const user = userEvent.setup()
    renderPanel({ role: STORAGE_ROLE, canManage: true })

    const dialog = screen.getByRole('dialog', { name: 'Detalle del rol' })
    expect(within(dialog).getByRole('heading', { name: 'Bodega' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Duplicar' })).toBeInTheDocument()
    // En la barra, Eliminar es solo el icono, con su nombre accesible.
    expect(within(dialog).getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
    // La equis de la cabecera es del panel de PC.
    expect(within(dialog).queryByRole('button', { name: 'Cerrar detalle' })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Volver' }))
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })

  it('en un rol de sistema el aviso va en el cuerpo, no en el pie', () => {
    renderPanel({ role: ADMIN_ROLE, canManage: false })
    const dialog = screen.getByRole('dialog', { name: 'Detalle del rol' })
    expect(within(dialog).getByText('Los roles de sistema vienen con Vigilia y no se modifican.')).toBeInTheDocument()
  })
})
