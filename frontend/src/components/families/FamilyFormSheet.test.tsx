import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeAvailableUnit, makeFamily, UNIT_B_ID, UNIT_ID } from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { availableUnitsKey } from '@/hooks/householdKeys'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { CondominiumOption, CreateFamilyPayload, Family, Unit, UpdateFamilyPayload } from '@/types/index'
import { FamilyFormSheet, type FamilyFormTarget } from './FamilyFormSheet'

const familyApi = vi.hoisted(() => ({
  createFamily: vi.fn<(payload: CreateFamilyPayload) => Promise<Family>>(),
  updateFamily: vi.fn<(variables: { id: string; formData: UpdateFamilyPayload }) => Promise<Family>>(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)
const unitApi = vi.hoisted(() => ({ getAvailableUnits: vi.fn<() => Promise<Unit[]>>() }))
vi.mock('@/api/UnitAPI', () => unitApi)
const onboardingApi = vi.hoisted(() => ({
  listCondominiums: vi.fn(async (): Promise<CondominiumOption[]> => [{ id: '51111111-1111-4111-8111-111111111111', name: 'San Lorenzo', slug: 'san-lorenzo' }]),
}))
vi.mock('@/api/OnboardingAPI', () => onboardingApi)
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
const onSaved = vi.fn()

function renderForm(target: FamilyFormTarget, role: HouseholdRoleKey = 'admin') {
  roleState.role = role
  return renderWithProviders(<FamilyFormSheet target={target} onClose={onClose} onSaved={onSaved} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  familyApi.createFamily.mockResolvedValue(makeFamily())
  familyApi.updateFamily.mockResolvedValue(makeFamily())
  unitApi.getAvailableUnits.mockResolvedValue([makeAvailableUnit()])
})

describe('FamilyFormSheet: crear', () => {
  it('el nombre es obligatorio', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create' })

    await user.click(await screen.findByRole('button', { name: 'Crear familia' }))

    expect(await screen.findByText('Escribe el nombre de la familia.')).toBeInTheDocument()
    expect(familyApi.createFamily).not.toHaveBeenCalled()
  })

  it('valida nombre 128 y descripción 256', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create' })
    const dialog = await screen.findByRole('dialog', { name: 'Nueva familia' })

    await user.click(within(dialog).getByLabelText('Nombre'))
    await user.paste('N'.repeat(129))
    await user.click(within(dialog).getByLabelText('Descripción'))
    await user.paste('D'.repeat(257))
    await user.click(within(dialog).getByRole('button', { name: 'Crear familia' }))

    expect(await within(dialog).findByText('El nombre admite hasta 128 caracteres.')).toBeInTheDocument()
    expect(within(dialog).getByText('La descripción admite hasta 256 caracteres.')).toBeInTheDocument()
  })

  it('crea con unidad disponible y descripción', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create' })
    const dialog = await screen.findByRole('dialog')

    await user.type(within(dialog).getByLabelText('Nombre'), 'Familia Soto')
    await user.type(within(dialog).getByLabelText('Descripción'), 'Arrendatarios')
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'A-201 · Departamento · Piso 2' })).toBeInTheDocument())
    await user.selectOptions(within(dialog).getByLabelText('Unidad'), UNIT_B_ID)
    await user.click(within(dialog).getByRole('button', { name: 'Crear familia' }))

    await waitFor(() =>
      expect(familyApi.createFamily).toHaveBeenCalledWith({ name: 'Familia Soto', description: 'Arrendatarios', unitId: UNIT_B_ID }),
    )
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('se abre con la unidad prellenada ("Crear familia" desde una unidad disponible)', async () => {
    renderForm({ mode: 'create', unitId: UNIT_B_ID })
    const dialog = await screen.findByRole('dialog')

    await waitFor(() => expect(within(dialog).getByLabelText('Unidad')).toHaveValue(UNIT_B_ID))
  })

  it('sin units.view-available no ofrece otras unidades y lo dice', async () => {
    renderForm({ mode: 'create' }, 'seguridad')
    const dialog = await screen.findByRole('dialog')

    expect(unitApi.getAvailableUnits).not.toHaveBeenCalled()
    expect(within(dialog).getAllByRole('option')).toHaveLength(1)
    expect(within(dialog).getByText(/No puedes ver las unidades disponibles/)).toBeInTheDocument()
  })

  it('el super administrador debe elegir condominio y viaja en el payload', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create' }, 'superadmin')
    const dialog = await screen.findByRole('dialog')

    await user.type(within(dialog).getByLabelText('Nombre'), 'Familia Soto')
    await user.click(within(dialog).getByRole('button', { name: 'Crear familia' }))
    expect(await within(dialog).findByText('Selecciona el condominio')).toBeInTheDocument()

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Condominio *' }), 'San Lorenzo')
    await user.click(within(dialog).getByRole('button', { name: 'Crear familia' }))
    await waitFor(() =>
      expect(familyApi.createFamily).toHaveBeenCalledWith({ name: 'Familia Soto', organizationId: '51111111-1111-4111-8111-111111111111' }),
    )
  })

  it('un 409 del servidor se muestra dentro del formulario', async () => {
    const user = userEvent.setup()
    familyApi.createFamily.mockRejectedValue(new ApiError('La unidad A-201 está desactivada. Actívala antes de asignarle una familia.', 409))
    renderForm({ mode: 'create' })
    const dialog = await screen.findByRole('dialog')

    await user.type(within(dialog).getByLabelText('Nombre'), 'Soto')
    await user.click(within(dialog).getByRole('button', { name: 'Crear familia' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Actívala antes de asignarle una familia')
  })
})

describe('FamilyFormSheet: editar', () => {
  it('ofrece la unidad actual, "Sin unidad" y las disponibles', async () => {
    renderForm({ mode: 'edit', family: makeFamily() })
    const dialog = await screen.findByRole('dialog', { name: 'Editar familia' })

    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'A-201 · Departamento · Piso 2' })).toBeInTheDocument())
    const options = within(dialog).getAllByRole('option').map((option) => option.textContent)
    expect(options).toEqual(['Sin unidad', '14 · Casa · actual', 'A-201 · Departamento · Piso 2'])
    expect(within(dialog).getByLabelText('Unidad')).toHaveValue(UNIT_ID)
  })

  it('"Sin unidad" ENVÍA unitId: null y avisa que queda en el historial', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', family: makeFamily() })
    const dialog = await screen.findByRole('dialog')

    await user.selectOptions(within(dialog).getByLabelText('Unidad'), '')
    expect(within(dialog).getByText('La familia dejará Casa 14. Queda anotado en el historial de la unidad con la fecha de hoy.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() =>
      expect(familyApi.updateFamily).toHaveBeenCalledWith({
        id: makeFamily().id,
        formData: { name: 'Familia Rojas Pérez', description: 'Propietarios', unitId: null },
      }),
    )
    const body = familyApi.updateFamily.mock.calls[0]?.[0].formData as Record<string, unknown>
    expect('unitId' in body).toBe(true)
  })

  it('sin cambiar la unidad no la envía, y nunca viaja organizationId', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', family: makeFamily() }, 'superadmin')
    const dialog = await screen.findByRole('dialog')

    expect(within(dialog).queryByRole('combobox', { name: 'Condominio *' })).not.toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('Descripción'))
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() =>
      expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: makeFamily().id, formData: { name: 'Familia Rojas Pérez', description: null } }),
    )
  })

  it('tolera una familia sin unidad', async () => {
    renderForm({ mode: 'edit', family: makeFamily({ unit: null }) })
    const dialog = await screen.findByRole('dialog')

    expect(within(dialog).getByLabelText('Unidad')).toHaveValue('')
    expect(within(dialog).queryByText(/La familia dejará/)).not.toBeInTheDocument()
  })
})

describe('FamilyFormSheet: cambios sin guardar', () => {
  it('sin cambios, Cancelar cierra sin preguntar', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create' })

    await user.click(await screen.findByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con cambios, Cancelar y Escape preguntan; "Seguir editando" conserva lo escrito', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'create' })
    const dialog = await screen.findByRole('dialog', { name: 'Nueva familia' })
    await user.type(within(dialog).getByLabelText('Nombre'), 'Familia Soto')

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Seguir editando' }))
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Familia Soto')

    await user.keyboard('{Escape}')
    expect(await screen.findByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('FamilyFormSheet: la unidad elegida deja de estar disponible', () => {
  const OTHER_UNIT_ID = '33333333-3333-4333-8333-333333333333'
  const OTHER = makeAvailableUnit({ id: OTHER_UNIT_ID, identifier: 'B-5', number: '5', block: 'B' })
  const UNAVAILABLE = 'Esa unidad ya no está disponible. Elige otra.'

  it('al editar: se conserva la elección, se avisa en el campo, no se guarda y nunca se envía unitId: null', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderForm({ mode: 'edit', family: makeFamily({ unit: null }) })
    const dialog = await screen.findByRole('dialog', { name: 'Editar familia' })
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'A-201 · Departamento · Piso 2' })).toBeInTheDocument())
    await user.selectOptions(within(dialog).getByLabelText('Unidad'), UNIT_B_ID)

    // Otra persona ocupó A-201 mientras el formulario estaba abierto: la lista se vuelve a pedir.
    unitApi.getAvailableUnits.mockResolvedValue([OTHER])
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: availableUnitsKey })
    })

    expect(await within(dialog).findByText(UNAVAILABLE)).toBeInTheDocument()
    const select = within(dialog).getByLabelText('Unidad')
    expect(select).toHaveValue(UNIT_B_ID)
    expect(select).toHaveAttribute('aria-invalid', 'true')
    expect(within(dialog).getByRole('option', { name: 'Unidad no disponible' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    expect(familyApi.updateFamily).not.toHaveBeenCalled()

    // Elige otra: el error desaparece y viaja la unidad elegida.
    await user.selectOptions(select, OTHER_UNIT_ID)
    expect(within(dialog).queryByText(UNAVAILABLE)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() =>
      expect(familyApi.updateFamily).toHaveBeenCalledWith({
        id: makeFamily().id,
        formData: { name: 'Familia Rojas Pérez', description: 'Propietarios', unitId: OTHER_UNIT_ID },
      }),
    )
  })

  it('al crear con una unidad preelegida que ya no está: avisa y no crea', async () => {
    const user = userEvent.setup()
    unitApi.getAvailableUnits.mockResolvedValue([OTHER])
    renderForm({ mode: 'create', unitId: UNIT_B_ID })
    const dialog = await screen.findByRole('dialog', { name: 'Nueva familia' })

    expect(await within(dialog).findByText(UNAVAILABLE)).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Unidad')).toHaveValue(UNIT_B_ID)
    await user.type(within(dialog).getByLabelText('Nombre'), 'Familia Soto')
    await user.click(within(dialog).getByRole('button', { name: 'Crear familia' }))

    expect(familyApi.createFamily).not.toHaveBeenCalled()
  })

  it('si la lista de unidades no carga no hay cómo saberlo: no se inventa el aviso ni se pierde la elección', async () => {
    unitApi.getAvailableUnits.mockRejectedValue(new ApiError('boom', 500))
    renderForm({ mode: 'create', unitId: UNIT_B_ID })
    const dialog = await screen.findByRole('dialog', { name: 'Nueva familia' })

    await waitFor(() => expect(unitApi.getAvailableUnits).toHaveBeenCalled())
    expect(within(dialog).queryByText(UNAVAILABLE)).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Unidad')).toHaveValue(UNIT_B_ID)
  })
})
