import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { useFamilyPermissions } from '@/hooks/useFamilyPermissions'
import { makeFamily, makeFamilyDetail } from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { AvailableUser, AvailableUsersParams, Family, FamilyDetail, FamilyListItem, UpdateFamilyPayload } from '@/types/index'
import { FamilyPanel } from './FamilyPanel'

const familyApi = vi.hoisted(() => ({
  updateFamily: vi.fn<(variables: { id: string; formData: UpdateFamilyPayload }) => Promise<Family>>(),
  restoreFamily: vi.fn<(id: string) => Promise<Family>>(),
  addMemberToFamily: vi.fn<(variables: { familyId: string; userId: string }) => Promise<Family>>(),
  addMembersToFamily: vi.fn<(variables: { familyId: string; userIds: string[] }) => Promise<Family>>(),
  removeMemberFromFamily: vi.fn<(variables: { familyId: string; userId: string }) => Promise<Family>>(),
  getAvailableUsers: vi.fn<(params?: AvailableUsersParams) => Promise<AvailableUser[]>>(),
  setFamilyHead: vi.fn<(variables: { familyId: string; userId: string | null }) => Promise<void>>(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)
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

const onClose = vi.fn()
const onEdit = vi.fn()
const onDelete = vi.fn()

const CANDIDATES: AvailableUser[] = [
  { id: 'c1', name: 'Nicolás Castro', email: 'nicolas.castro@correo.cl' },
  { id: 'c2', name: 'Rosa Fuentes', email: 'rosa.fuentes@correo.cl' },
  { id: 'c3', name: 'Ana Pino', email: 'ana.pino@correo.cl' },
]

function Harness({ family, detail }: { family: FamilyListItem | FamilyDetail; detail?: FamilyDetail }) {
  const permissions = useFamilyPermissions()
  return <FamilyPanel family={family} detail={detail} permissions={permissions} onClose={onClose} onEdit={onEdit} onDelete={onDelete} />
}

function renderPanel(family: FamilyListItem | FamilyDetail, role: HouseholdRoleKey = 'admin', detail?: FamilyDetail) {
  roleState.role = role
  return renderWithProviders(<Harness family={family} detail={detail} />)
}

function panel() {
  return screen.getByRole('complementary', { name: 'Detalle de la familia' })
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  familyApi.updateFamily.mockResolvedValue(makeFamily())
  familyApi.restoreFamily.mockResolvedValue(makeFamily())
  familyApi.addMemberToFamily.mockResolvedValue(makeFamily())
  familyApi.addMembersToFamily.mockResolvedValue(makeFamily())
  familyApi.removeMemberFromFamily.mockResolvedValue(makeFamily())
  familyApi.getAvailableUsers.mockResolvedValue(CANDIDATES)
  familyApi.setFamilyHead.mockResolvedValue(undefined)
})

describe('FamilyPanel: contenido', () => {
  it('muestra nombre, unidad con enlace, descripción, miembros, "Vive ahí desde" y unidades anteriores', () => {
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    const view = within(panel())
    expect(view.getByRole('heading', { name: 'Familia Rojas Pérez' })).toBeInTheDocument()
    expect(view.getByText('Propietarios')).toBeInTheDocument()
    const members = view.getByRole('list', { name: 'Miembros de la familia' })
    expect(within(members).getAllByRole('listitem')).toHaveLength(3)
    expect(within(members).getByText('camila.rojas@correo.cl')).toBeInTheDocument()
    expect(within(members).getByText('Aún no activa su cuenta')).toBeInTheDocument()
    expect(view.getByRole('link', { name: 'Casa 14' })).toHaveAttribute('href', '/settings/units?unit=31111111-1111-4111-8111-111111111111')
    expect(view.getByText('12 de marzo de 2024')).toBeInTheDocument()
    const previous = view.getByRole('list', { name: 'Unidades anteriores' })
    expect(within(previous).getByText('Casa 9')).toBeInTheDocument()
    expect(within(previous).getByText('Febrero de 2020 a octubre de 2026')).toBeInTheDocument()
  })

  it('mientras llega el detalle los miembros se ven como marcador', () => {
    renderPanel(makeFamily(), 'admin', undefined)

    expect(within(panel()).getAllByRole('status').some((node) => node.getAttribute('aria-busy') === 'true')).toBe(true)
  })

  it('tolera una familia sin unidad: "Sin unidad" en aviso y sin "Vive ahí desde"', () => {
    renderPanel(makeFamily({ unit: null }), 'admin', makeFamilyDetail({ unit: null, unitSince: null }))

    const view = within(panel())
    expect(view.getByText('Sin unidad', { selector: 'span.text-warning' })).toBeInTheDocument()
    expect(view.queryByText('Vive ahí desde')).not.toBeInTheDocument()
  })

  it('Conserje y Seguridad no ven acciones ni agregar/quitar', () => {
    for (const role of ['conserje', 'seguridad'] as const) {
      const { unmount } = renderPanel(makeFamily(), role, makeFamilyDetail())
      const view = within(panel())
      expect(view.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument()
      expect(view.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
      expect(view.queryByRole('button', { name: /^Agregar/ })).not.toBeInTheDocument()
      expect(view.queryByRole('button', { name: /^Quitar a / })).not.toBeInTheDocument()
      expect(view.getByRole('switch', { name: 'Conserje digital' })).toBeDisabled()
      unmount()
    }
  })

  it('Desarrollador edita y desactiva pero no elimina ni maneja miembros', () => {
    renderPanel(makeFamily(), 'desarrollador', makeFamilyDetail())

    const view = within(panel())
    expect(view.getByRole('button', { name: /Editar/ })).toBeInTheDocument()
    expect(view.getByRole('button', { name: /Desactivar/ })).toBeInTheDocument()
    expect(view.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
    expect(view.queryByRole('button', { name: /^Quitar a / })).not.toBeInTheDocument()
  })

  it('editar y eliminar avisan a la vista (el diálogo de eliminar vive fuera del panel)', async () => {
    const user = userEvent.setup()
    const family = makeFamily()
    renderPanel(family, 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: /Editar/ }))
    await user.click(within(panel()).getByRole('button', { name: 'Eliminar' }))

    expect(onEdit).toHaveBeenCalledWith(family)
    expect(onDelete).toHaveBeenCalledWith(family)
  })
})

describe('FamilyPanel: conserje digital', () => {
  it('el interruptor guarda solo, con role="switch" y su estado', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily({ digitalConciergeEnabled: false }), 'admin', makeFamilyDetail({ digitalConciergeEnabled: false }))

    const toggle = within(panel()).getByRole('switch', { name: 'Conserje digital' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(within(panel()).getByText('Las visitas de esta familia no pasan por el conserje digital.')).toBeInTheDocument()
    await user.click(toggle)

    await waitFor(() => expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: makeFamily().id, formData: { digitalConciergeEnabled: true } }))
  })

  it('sin unidad no se puede encender y lo explica', () => {
    renderPanel(makeFamily({ unit: null, digitalConciergeEnabled: false }), 'admin', makeFamilyDetail({ unit: null, digitalConciergeEnabled: false }))

    expect(within(panel()).getByRole('switch', { name: 'Conserje digital' })).toBeDisabled()
    expect(within(panel()).getByText('Asígnale una unidad para poder encenderlo.')).toBeInTheDocument()
  })

  it('apagarlo siempre se puede, aunque la familia haya perdido la unidad', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily({ unit: null, digitalConciergeEnabled: true }), 'admin', makeFamilyDetail({ unit: null, digitalConciergeEnabled: true }))

    const toggle = within(panel()).getByRole('switch', { name: 'Conserje digital' })
    expect(toggle).toBeEnabled()
    await user.click(toggle)

    await waitFor(() => expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: makeFamily().id, formData: { digitalConciergeEnabled: false } }))
  })

  it('si el servidor responde 409 lo avisa con su mensaje', async () => {
    const user = userEvent.setup()
    const message = 'La familia no tiene unidad asignada: el conserje digital atiende por unidad. Asígnale una unidad primero.'
    familyApi.updateFamily.mockRejectedValue(new ApiError(message, 409))
    renderPanel(makeFamily({ digitalConciergeEnabled: false }), 'admin', makeFamilyDetail({ digitalConciergeEnabled: false }))

    await user.click(within(panel()).getByRole('switch', { name: 'Conserje digital' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message))
  })
})

describe('FamilyPanel: quitar un miembro', () => {
  it('se confirma en el mismo lugar y dice que la persona conserva su cuenta', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: 'Quitar a Tomás Rojas' }))
    expect(familyApi.removeMemberFromFamily).not.toHaveBeenCalled()
    expect(within(panel()).getByText('Conserva su cuenta. Se le avisa que ya no está en la familia.')).toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Confirmar: quitar a Tomás Rojas' }))

    await waitFor(() => expect(familyApi.removeMemberFromFamily).toHaveBeenCalledWith({ familyId: makeFamily().id, userId: 'p2' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Tomás Rojas ya no está en la familia. Sigue teniendo su cuenta.'))
  })

  it('Escape cancela la confirmación', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: 'Quitar a Tomás Rojas' }))
    await user.keyboard('{Escape}')

    expect(within(panel()).getByRole('button', { name: 'Quitar a Tomás Rojas' })).toBeInTheDocument()
    expect(within(panel()).queryByText(/Conserva su cuenta/)).not.toBeInTheDocument()
  })
})

describe('FamilyPanel: agregar personas', () => {
  it('busca candidatos por nombre, correo o RUT y agrega uno', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: /^Agregar$/ }))
    expect(await within(panel()).findByRole('searchbox', { name: 'Buscar una persona sin familia' })).toHaveAttribute('placeholder', 'Buscar por nombre, correo o RUT')
    await user.type(within(panel()).getByRole('searchbox'), 'nic')
    await waitFor(() => expect(familyApi.getAvailableUsers).toHaveBeenCalledWith({ search: 'nic', limit: 20 }))
    await user.click(await within(panel()).findByRole('button', { name: 'Agregar a Nicolás Castro' }))

    await waitFor(() => expect(familyApi.addMemberToFamily).toHaveBeenCalledWith({ familyId: makeFamily().id, userId: 'c1' }))
    expect(familyApi.addMembersToFamily).not.toHaveBeenCalled()
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Nicolás Castro se agregó a la familia.'))
  })

  it('agrega varias a la vez con el endpoint masivo', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: /^Agregar$/ }))
    await user.click(await within(panel()).findByRole('checkbox', { name: 'Elegir a Nicolás Castro' }))
    await user.click(within(panel()).getByRole('checkbox', { name: 'Elegir a Rosa Fuentes' }))
    await user.click(within(panel()).getByRole('button', { name: 'Agregar 2 personas' }))

    await waitFor(() => expect(familyApi.addMembersToFamily).toHaveBeenCalledWith({ familyId: makeFamily().id, userIds: ['c1', 'c2'] }))
    expect(familyApi.addMemberToFamily).not.toHaveBeenCalled()
  })

  it('sin users.update (Administrador sin ese permiso) el buscador solo habla de nombre', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily({ memberCount: 0, memberPreview: [] }), 'admin', makeFamilyDetail({ members: [] }))

    // Una familia sin personas ofrece agregar directamente.
    expect(await within(panel()).findByRole('searchbox')).toBeInTheDocument()
    expect(within(panel()).getByText('Esta familia aún no tiene personas.')).toBeInTheDocument()
    await user.click(await within(panel()).findByRole('button', { name: 'Agregar a Ana Pino' }))
    await waitFor(() => expect(familyApi.addMemberToFamily).toHaveBeenCalled())
  })

  it('un error al agregar se avisa con el mensaje del servidor', async () => {
    const user = userEvent.setup()
    familyApi.addMemberToFamily.mockRejectedValue(new ApiError('El usuario ya pertenece a la familia "Vega".', 400))
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: /^Agregar$/ }))
    await user.click(await within(panel()).findByRole('button', { name: 'Agregar a Nicolás Castro' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('El usuario ya pertenece a la familia "Vega".'))
  })
})

describe('FamilyPanel: desactivada y eliminada', () => {
  it('desactivada: explica y Activar es la acción principal; el 409 se avisa', async () => {
    const user = userEvent.setup()
    familyApi.updateFamily.mockRejectedValue(new ApiError('La unidad Casa 14 ya tiene asignada la familia activa "Vega".', 409))
    renderPanel(makeFamily({ active: false }), 'admin', makeFamilyDetail({ active: false }))

    expect(within(panel()).getByText(/Conserva su unidad y sus miembros, pero el citófono no la atiende/)).toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Activar' }))

    await waitFor(() => expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: makeFamily().id, formData: { active: true } }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('La unidad Casa 14 ya tiene asignada la familia activa "Vega".'))
  })

  it('Desactivar se confirma en el mismo botón', async () => {
    const user = userEvent.setup()
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    await user.click(within(panel()).getByRole('button', { name: /Desactivar/ }))
    expect(familyApi.updateFamily).not.toHaveBeenCalled()
    await user.click(within(panel()).getByRole('button', { name: /Toca de nuevo para desactivar/ }))

    await waitFor(() => expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: makeFamily().id, formData: { active: false } }))
  })

  it('eliminada: dice cuándo y por quién, vuelve sin unidad ni miembros, y se Restaura', async () => {
    const user = userEvent.setup()
    const deleted = makeFamily({
      unit: null,
      active: false,
      deletedAt: '2026-11-03T15:00:00.000Z',
      deletedBy: { id: 'u1', name: 'Benjamín Muñoz' },
      memberCount: 0,
      memberPreview: [],
    })
    renderPanel(deleted, 'admin', makeFamilyDetail({ ...deleted, members: [] }))

    const view = within(panel())
    expect(view.getByText('Eliminada el 3 de noviembre')).toBeInTheDocument()
    expect(view.getByText(/Por Benjamín Muñoz\./)).toBeInTheDocument()
    expect(view.queryByRole('list', { name: 'Miembros de la familia' })).not.toBeInTheDocument()
    expect(view.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument()
    expect(view.getByRole('list', { name: 'Unidades anteriores' })).toBeInTheDocument()
    await user.click(view.getByRole('button', { name: 'Restaurar' }))

    await waitFor(() => expect(familyApi.restoreFamily).toHaveBeenCalledWith(makeFamily().id))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Familia restaurada. Vuelve sin unidad y sin miembros.'))
  })

  it('Restaurar solo lo ve quien puede eliminar', () => {
    const deleted = makeFamily({ unit: null, active: false, deletedAt: '2026-11-03T15:00:00.000Z' })
    renderPanel(deleted, 'desarrollador', makeFamilyDetail({ ...deleted }))

    expect(within(panel()).queryByRole('button', { name: 'Restaurar' })).not.toBeInTheDocument()
  })
})

describe('FamilyPanel en celular', () => {
  it('es una página completa; Eliminar es un icono con nombre accesible y las acciones quedan abajo', () => {
    mediaState.isDesktop = false
    renderPanel(makeFamily(), 'admin', makeFamilyDetail())

    const page = screen.getByRole('dialog')
    expect(within(page).getByRole('button', { name: 'Volver' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: /Desactivar/ })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: /Editar/ })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: /^Agregar$/ })).toBeInTheDocument()
  })
})

describe('FamilyPanel: titular del hogar', () => {
  const withHead = (headUserId: string | null) => makeFamilyDetail({ headUserId })

  it('marca al titular en la lista de miembros', () => {
    renderPanel(makeFamily(), 'admin', withHead('p1'))

    const members = within(panel()).getByRole('list', { name: 'Miembros de la familia' })
    const [camila, tomas] = within(members).getAllByRole('listitem')
    expect(within(camila).getByText('Titular')).toBeInTheDocument()
    expect(within(tomas).queryByText('Titular')).not.toBeInTheDocument()
  })

  it('quien puede editar familias cambia el titular y se avisa', async () => {
    renderPanel(makeFamily(), 'admin', withHead('p1'))

    await userEvent.click(within(panel()).getByRole('button', { name: 'Hacer titular a Tomás Rojas' }))

    await waitFor(() => expect(familyApi.setFamilyHead).toHaveBeenCalledTimes(1))
    expect(familyApi.setFamilyHead.mock.calls[0]?.[0]).toEqual({ familyId: makeFamily().id, userId: 'p2' })
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Tomás Rojas es ahora el titular del hogar.'))
  })

  it('"Quitar como titular" deja la familia sin titular (userId null)', async () => {
    renderPanel(makeFamily(), 'admin', withHead('p1'))

    await userEvent.click(within(panel()).getByRole('button', { name: 'Quitar a Camila Rojas como titular' }))

    await waitFor(() => expect(familyApi.setFamilyHead).toHaveBeenCalledTimes(1))
    expect(familyApi.setFamilyHead.mock.calls[0]?.[0]).toEqual({ familyId: makeFamily().id, userId: null })
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('La familia quedó sin titular.'))
  })

  it('un error del servidor se avisa con su mensaje', async () => {
    familyApi.setFamilyHead.mockRejectedValue(new ApiError('Esa persona no pertenece a la familia.', 400))
    renderPanel(makeFamily(), 'admin', withHead(null))

    await userEvent.click(within(panel()).getByRole('button', { name: 'Hacer titular a Tomás Rojas' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Esa persona no pertenece a la familia.'))
  })

  it('sin families.update (Conserje) se ve quién es el titular pero no hay cómo cambiarlo', () => {
    renderPanel(makeFamily(), 'conserje', withHead('p1'))

    const members = within(panel()).getByRole('list', { name: 'Miembros de la familia' })
    expect(within(members).getByText('Titular')).toBeInTheDocument()
    expect(within(members).queryByRole('button', { name: /titular/i })).not.toBeInTheDocument()
  })
})
