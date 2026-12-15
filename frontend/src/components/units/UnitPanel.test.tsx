import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useFamilyPermissions } from '@/hooks/useFamilyPermissions'
import { useUnitPermissions } from '@/hooks/useUnitPermissions'
import { ApiError } from '@/helpers/httpErrors'
import { makeAvailableUnit, makeUnit, makeUnitDetail, UNIT_ID } from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Unit, UnitDetail, UnitListItem, UpdateUnitPayload } from '@/types/index'
import { UnitPanel } from './UnitPanel'

const unitApi = vi.hoisted(() => ({
  updateUnit: vi.fn<(variables: { id: string; formData: UpdateUnitPayload }) => Promise<Unit>>(),
  deleteUnit: vi.fn<(id: string) => Promise<void>>(),
  restoreUnit: vi.fn<(id: string) => Promise<Unit>>(),
}))
vi.mock('@/api/UnitAPI', () => unitApi)
// El panel abre "Asignar una familia" con esta API.
vi.mock('@/api/FamilyAPI', () => ({ listFamilies: vi.fn(), updateFamily: vi.fn() }))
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
const onAssignFamily = vi.fn()

function Harness({ unit, detail }: { unit: UnitListItem; detail?: UnitDetail }) {
  const permissions = useUnitPermissions()
  const familyPermissions = useFamilyPermissions()
  return (
    <UnitPanel
      unit={unit}
      detail={detail}
      permissions={permissions}
      familyPermissions={familyPermissions}
      onClose={onClose}
      onEdit={onEdit}
      onAssignFamily={onAssignFamily}
    />
  )
}

function renderPanel(unit: UnitListItem, role: HouseholdRoleKey = 'admin', detail?: UnitDetail) {
  roleState.role = role
  return renderWithProviders(<Harness unit={unit} detail={detail} />)
}

function panel() {
  return screen.getByRole('complementary', { name: 'Detalle de la unidad' })
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  unitApi.updateUnit.mockResolvedValue(makeUnit())
  unitApi.deleteUnit.mockResolvedValue(undefined)
  unitApi.restoreUnit.mockResolvedValue(makeUnit())
})

describe('UnitPanel: ocupada', () => {
  it('dice quién vive, con enlace a la familia, y muestra los datos', () => {
    renderPanel(makeUnit(), 'admin', makeUnitDetail())

    const view = within(panel())
    expect(view.getByRole('heading', { name: 'Casa 14' })).toBeInTheDocument()
    expect(view.getByText('Vive aquí')).toBeInTheDocument()
    expect(view.getAllByText('Familia Rojas Pérez')).toHaveLength(2) // quien vive hoy y la fila vigente del historial
    expect(view.getByText('4 personas · conserje digital encendido')).toBeInTheDocument()
    expect(view.getByRole('link', { name: /Ver la familia/ })).toHaveAttribute('href', `/settings/families?family=41111111-1111-4111-8111-111111111111`)
    const facts = Object.fromEntries(view.getAllByRole('term').map((term) => [term.textContent, term.nextElementSibling?.textContent]))
    expect(facts).toMatchObject({ Número: '14', Tipo: 'Casa', 'En el citófono': 'Las visitas marcan 14', Creada: '3 de marzo de 2024' })
  })

  it('muestra Bloque y Piso solo cuando existen', () => {
    renderPanel(makeUnit({ block: 'A', number: '101', identifier: 'A-101', floor: -1, type: 'Bodega' }), 'admin', makeUnitDetail())

    const terms = within(panel()).getAllByRole('term').map((term) => term.textContent)
    expect(terms).toEqual(expect.arrayContaining(['Bloque', 'Número', 'Tipo', 'Piso']))
    expect(within(panel()).getByText('Subterráneo 1', { selector: 'dd' })).toBeInTheDocument()
  })

  it('el historial lista las familias, la vigente con "Ahora", y marca las eliminadas', () => {
    renderPanel(makeUnit(), 'admin', makeUnitDetail())

    const history = within(panel()).getByRole('list', { name: 'Familias que han vivido aquí' })
    const rows = within(history).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]!).getByText('Desde el 12 de marzo de 2024')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Ahora')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Enero de 2022 a febrero de 2024')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('(eliminada)')).toBeInTheDocument()
  })

  it('un historial vacío lo dice, y mientras carga muestra un marcador', () => {
    const { unmount } = renderPanel(makeUnit(), 'admin', makeUnitDetail({ occupancyHistory: [] }))
    expect(within(panel()).getByText('Esta unidad aún no ha tenido familias.')).toBeInTheDocument()
    unmount()

    renderPanel(makeUnit(), 'admin', undefined)
    expect(within(panel()).getAllByRole('status').some((node) => node.getAttribute('aria-busy') === 'true')).toBe(true)
  })

  it('Desactivar con una familia viviendo ahí abre "Primero libera la unidad" con enlace a la familia, sin llamar al servidor', async () => {
    const user = userEvent.setup()
    renderPanel(makeUnit(), 'admin', makeUnitDetail())

    await user.click(within(panel()).getByRole('button', { name: /Desactivar/ }))

    const sheet = await screen.findByRole('dialog', { name: 'Primero libera la unidad' })
    expect(within(sheet).getByText(/En Casa 14 vive la familia Familia Rojas Pérez/)).toBeInTheDocument()
    expect(within(sheet).getByRole('link', { name: 'Ver la familia' })).toHaveAttribute('href', '/settings/families?family=41111111-1111-4111-8111-111111111111')
    expect(unitApi.updateUnit).not.toHaveBeenCalled()
  })

  it('Eliminar con una familia viviendo ahí también pide liberarla primero', async () => {
    const user = userEvent.setup()
    renderPanel(makeUnit(), 'admin', makeUnitDetail())

    await user.click(within(panel()).getByRole('button', { name: 'Eliminar' }))

    expect(await screen.findByRole('dialog', { name: 'Primero libera la unidad' })).toBeInTheDocument()
    expect(unitApi.deleteUnit).not.toHaveBeenCalled()
  })

  it('el pie sigue los permisos: Administrador ve Eliminar, Desactivar y Editar', () => {
    renderPanel(makeUnit(), 'admin', makeUnitDetail())

    const view = within(panel())
    expect(view.getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
    expect(view.getByRole('button', { name: /Desactivar/ })).toBeInTheDocument()
    expect(view.getByRole('button', { name: /Editar/ })).toBeInTheDocument()
  })

  it('Desarrollador puede editar y desactivar pero el servidor le permite también eliminar (units.*)', () => {
    renderPanel(makeUnit(), 'desarrollador', makeUnitDetail())

    expect(within(panel()).getByRole('button', { name: /Editar/ })).toBeInTheDocument()
  })

  it('Conserje y Seguridad no ven ninguna acción', () => {
    for (const role of ['conserje', 'seguridad'] as const) {
      const { unmount } = renderPanel(makeUnit(), role, makeUnitDetail())
      const view = within(panel())
      expect(view.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument()
      expect(view.queryByRole('button', { name: /Desactivar/ })).not.toBeInTheDocument()
      expect(view.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
      unmount()
    }
  })

  it('cerrar y editar avisan a la vista', async () => {
    const user = userEvent.setup()
    const unit = makeUnit()
    renderPanel(unit, 'admin', makeUnitDetail())

    await user.click(within(panel()).getByRole('button', { name: 'Cerrar detalle' }))
    await user.click(within(panel()).getByRole('button', { name: /Editar/ }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledWith(unit)
  })
})

describe('UnitPanel: disponible', () => {
  it('ofrece asignar una familia o crear una nueva', async () => {
    const user = userEvent.setup()
    const unit = makeAvailableUnit()
    renderPanel(unit, 'admin', makeUnitDetail({ ...unit, occupancyHistory: [] }))

    const view = within(panel())
    expect(view.getByText('Disponible')).toBeInTheDocument()
    expect(view.getByText(/No vive ninguna familia/)).toBeInTheDocument()
    expect(view.getByRole('link', { name: /Crear familia/ })).toHaveAttribute('href', `/settings/families?new=1&unit=${unit.id}`)
    await user.click(view.getByRole('button', { name: /Asignar una familia/ }))
    expect(onAssignFamily).toHaveBeenCalledWith(unit)
  })

  it('sin permisos de familias no ofrece ninguna de las dos', () => {
    renderPanel(makeAvailableUnit(), 'seguridad', undefined)

    expect(within(panel()).queryByRole('button', { name: /Asignar una familia/ })).not.toBeInTheDocument()
    expect(within(panel()).queryByRole('link', { name: /Crear familia/ })).not.toBeInTheDocument()
  })

  it('Desactivar se confirma en el mismo botón y desactiva', async () => {
    const user = userEvent.setup()
    const unit = makeAvailableUnit()
    renderPanel(unit, 'admin', makeUnitDetail({ ...unit, occupancyHistory: [] }))

    await user.click(within(panel()).getByRole('button', { name: /Desactivar/ }))
    expect(unitApi.updateUnit).not.toHaveBeenCalled()
    await user.click(within(panel()).getByRole('button', { name: /Toca de nuevo para desactivar/ }))

    await waitFor(() => expect(unitApi.updateUnit).toHaveBeenCalledWith({ id: unit.id, formData: { active: false } }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Unidad desactivada.'))
  })

  it('si el servidor responde 409 al desactivar muestra "Primero libera la unidad" con su mensaje', async () => {
    const user = userEvent.setup()
    const message = 'No se puede desactivar ni eliminar la unidad A-201 porque vive la familia "Vega".'
    unitApi.updateUnit.mockRejectedValue(new ApiError(message, 409))
    renderPanel(makeAvailableUnit(), 'admin', undefined)

    await user.click(within(panel()).getByRole('button', { name: /Desactivar/ }))
    await user.click(within(panel()).getByRole('button', { name: /Toca de nuevo para desactivar/ }))

    const sheet = await screen.findByRole('dialog', { name: 'Primero libera la unidad' })
    expect(within(sheet).getByText(message)).toBeInTheDocument()
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('Eliminar se confirma en el mismo botón y elimina', async () => {
    const user = userEvent.setup()
    const unit = makeAvailableUnit()
    renderPanel(unit, 'admin', undefined)

    await user.click(within(panel()).getByRole('button', { name: 'Eliminar' }))
    await user.click(within(panel()).getByRole('button', { name: /Toca de nuevo para eliminar/ }))

    await waitFor(() => expect(unitApi.deleteUnit).toHaveBeenCalledWith(unit.id))
  })
})

describe('UnitPanel: desactivada y eliminada', () => {
  it('desactivada: explica y la acción principal es Activar', async () => {
    const user = userEvent.setup()
    const unit = makeUnit({
      active: false,
      currentFamily: null,
      deactivatedAt: '2026-11-03T15:00:00.000Z',
      deactivatedBy: { id: 'u1', name: 'Benjamín Muñoz' },
    })
    renderPanel(unit, 'admin', undefined)

    const view = within(panel())
    expect(view.getByText('Desactivada', { selector: 'p' })).toBeInTheDocument()
    expect(view.getByText(/No se puede asignar a una familia ni aparece en el citófono/)).toBeInTheDocument()
    expect(view.getByText('3 de noviembre de 2026')).toBeInTheDocument()
    expect(view.getByText('Benjamín Muñoz')).toBeInTheDocument()
    await user.click(view.getByRole('button', { name: 'Activar' }))
    await waitFor(() => expect(unitApi.updateUnit).toHaveBeenCalledWith({ id: UNIT_ID, formData: { active: true } }))
  })

  it('eliminada: dice cuándo y se puede Restaurar; no se edita', async () => {
    const user = userEvent.setup()
    const unit = makeUnit({
      active: false,
      currentFamily: null,
      deletedAt: '2026-11-03T15:00:00.000Z',
      deletedBy: { id: 'u1', name: 'Benjamín Muñoz' },
    })
    renderPanel(unit, 'admin', undefined)

    const view = within(panel())
    expect(view.getByText('Eliminada el 3 de noviembre')).toBeInTheDocument()
    expect(view.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument()
    await user.click(view.getByRole('button', { name: 'Restaurar' }))
    await waitFor(() => expect(unitApi.restoreUnit).toHaveBeenCalledWith(UNIT_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Unidad restaurada. Vuelve sin familia.'))
  })

  it('un error al restaurar (409 por identificador repetido) se avisa con el mensaje del servidor', async () => {
    const user = userEvent.setup()
    unitApi.restoreUnit.mockRejectedValue(new ApiError('No se puede restaurar: ya existe otra unidad con el identificador "14"', 409))
    renderPanel(makeUnit({ currentFamily: null, deletedAt: '2026-11-03T15:00:00.000Z' }), 'admin', undefined)

    await user.click(within(panel()).getByRole('button', { name: 'Restaurar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No se puede restaurar: ya existe otra unidad con el identificador "14"'))
  })
})

describe('UnitPanel en celular', () => {
  it('es una página completa con las acciones fijas abajo', () => {
    mediaState.isDesktop = false
    renderPanel(makeAvailableUnit(), 'admin', undefined)

    const page = screen.getByRole('dialog')
    expect(within(page).getByRole('button', { name: 'Volver' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: /Editar/ })).toBeInTheDocument()
  })
})
