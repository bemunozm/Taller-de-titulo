import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeAvailableUnit, makeUnit, makeUnitPage, UNIT_B_ID } from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { CondominiumOption, CreateUnitPayload, ListUnitsParams, Unit, UnitPage, UpdateUnitPayload } from '@/types/index'
import { UnitFormSheet, type UnitFormTarget } from './UnitFormSheet'

const unitApi = vi.hoisted(() => ({
  createUnit: vi.fn<(payload: CreateUnitPayload) => Promise<Unit>>(),
  updateUnit: vi.fn<(variables: { id: string; formData: UpdateUnitPayload }) => Promise<Unit>>(),
  listUnits: vi.fn<(params?: ListUnitsParams) => Promise<UnitPage>>(),
}))
vi.mock('@/api/UnitAPI', () => unitApi)

// El selector de condominio (solo super administrador) pide la lista a la API.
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
const onViewExisting = vi.fn()

function renderForm(target: UnitFormTarget, role: HouseholdRoleKey = 'admin') {
  roleState.role = role
  return renderWithProviders(<UnitFormSheet target={target} onClose={onClose} onSaved={onSaved} onViewExisting={onViewExisting} />)
}

const CREATE: UnitFormTarget = { mode: 'create' }

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  unitApi.createUnit.mockResolvedValue(makeUnit())
  unitApi.updateUnit.mockResolvedValue(makeUnit())
  unitApi.listUnits.mockResolvedValue(makeUnitPage([]))
})

describe('UnitFormSheet: crear', () => {
  it('muestra "Se identificará como" con el bloque en mayúsculas y lo actualiza al escribir', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)

    const dialog = await screen.findByRole('dialog', { name: 'Nueva unidad' })
    expect(within(dialog).getByLabelText('Identificador')).toHaveTextContent('—')
    await user.type(within(dialog).getByLabelText('Bloque'), 'a')
    await user.type(within(dialog).getByLabelText('Número'), '305')

    expect(within(dialog).getByLabelText('Identificador')).toHaveTextContent('A-305')
  })

  it('el número es obligatorio: no envía y lo dice junto al campo', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)

    await user.click(await screen.findByRole('button', { name: 'Crear unidad' }))

    expect(await screen.findByText('Escribe el número de la unidad.')).toBeInTheDocument()
    expect(screen.getByLabelText('Número')).toHaveAttribute('aria-invalid', 'true')
    expect(unitApi.createUnit).not.toHaveBeenCalled()
  })

  it('valida los límites del contrato: bloque 16, número 16 y piso entre -20 y 200', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    await screen.findByRole('dialog')

    fireEvent.change(screen.getByLabelText('Bloque'), { target: { value: 'B'.repeat(17) } })
    fireEvent.change(screen.getByLabelText('Número'), { target: { value: '1'.repeat(17) } })
    fireEvent.change(screen.getByLabelText('Piso'), { target: { value: '201' } })
    await user.click(screen.getByRole('button', { name: 'Crear unidad' }))

    expect(await screen.findByText('El bloque admite hasta 16 caracteres.')).toBeInTheDocument()
    expect(screen.getByText('El número admite hasta 16 caracteres.')).toBeInTheDocument()
    expect(screen.getByText('El piso debe estar entre -20 y 200.')).toBeInTheDocument()
    expect(unitApi.createUnit).not.toHaveBeenCalled()
  })

  it('envía tipo, bloque, número y un piso negativo; muestra "Subterráneo" y avisa al guardar', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await screen.findByRole('dialog')

    await user.click(within(dialog).getByRole('button', { name: 'Bodega' }))
    await user.type(within(dialog).getByLabelText('Bloque'), 'b')
    await user.type(within(dialog).getByLabelText('Número'), '12')
    await user.type(within(dialog).getByLabelText('Piso'), '-1')
    expect(within(dialog).getByText('Subterráneo 1')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Crear unidad' }))

    await waitFor(() => expect(unitApi.createUnit).toHaveBeenCalledWith({ number: '12', block: 'b', floor: -1, type: 'Bodega' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(onSaved.mock.calls[0]?.[1]).toBe('create')
    expect(toastMock.success).toHaveBeenCalledWith('Unidad creada.')
  })

  it('los tipos son los que se guardan hoy, sin renombrar', async () => {
    renderForm(CREATE)
    const dialog = await screen.findByRole('dialog')

    const chips = within(within(dialog).getByRole('group', { name: 'Tipo' })).getAllByRole('button').map((chip) => chip.textContent)
    expect(chips).toEqual(['Departamento', 'Casa', 'Local Comercial', 'Bodega', 'Estacionamiento', 'Oficina'])
  })

  it('un identificador repetido (409) queda en el campo con enlace a la unidad que ya existe', async () => {
    const user = userEvent.setup()
    unitApi.createUnit.mockRejectedValue(new ApiError('Ya existe una unidad con el identificador "A-305"', 409))
    unitApi.listUnits.mockResolvedValue(makeUnitPage([makeAvailableUnit({ identifier: 'A-305', number: '305' })]))
    renderForm(CREATE)
    const dialog = await screen.findByRole('dialog')

    await user.type(within(dialog).getByLabelText('Bloque'), 'a')
    await user.type(within(dialog).getByLabelText('Número'), '305')
    await user.click(within(dialog).getByRole('button', { name: 'Crear unidad' }))

    expect(await within(dialog).findByText('Ya existe la unidad A-305.')).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
    await user.click(await within(dialog).findByRole('button', { name: /Ver esa unidad/ }))
    expect(onViewExisting).toHaveBeenCalledWith(UNIT_B_ID)
  })

  it('el condominio solo lo pide al super administrador y es obligatorio', async () => {
    const user = userEvent.setup()
    renderForm(CREATE, 'superadmin')
    const dialog = await screen.findByRole('dialog')

    await user.type(within(dialog).getByLabelText('Número'), '7')
    await user.click(within(dialog).getByRole('button', { name: 'Crear unidad' }))
    expect(await within(dialog).findByText('Selecciona el condominio')).toBeInTheDocument()
    expect(unitApi.createUnit).not.toHaveBeenCalled()

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Condominio *' }), 'San Lorenzo')
    await user.click(within(dialog).getByRole('button', { name: 'Crear unidad' }))
    await waitFor(() =>
      expect(unitApi.createUnit).toHaveBeenCalledWith({ number: '7', organizationId: '51111111-1111-4111-8111-111111111111' }),
    )
  })

  it('un administrador de condominio no ve el selector de condominio', async () => {
    renderForm(CREATE, 'admin')
    await screen.findByRole('dialog')

    expect(screen.queryByRole('combobox', { name: 'Condominio *' })).not.toBeInTheDocument()
  })
})

describe('UnitFormSheet: editar', () => {
  const unit = makeUnit({ block: 'A', number: '303', identifier: 'A-303', floor: 3, type: 'Departamento', currentFamily: null })

  it('parte de los valores de la unidad y avisa al cambiar el número', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', unit })
    const dialog = await screen.findByRole('dialog', { name: 'Editar unidad' })

    expect(within(dialog).getByLabelText('Número')).toHaveValue('303')
    expect(within(dialog).getByLabelText('Piso')).toHaveValue(3)
    expect(within(dialog).getByRole('button', { name: 'Departamento' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(dialog).queryByText(/Antes era/)).not.toBeInTheDocument()

    await user.clear(within(dialog).getByLabelText('Número'))
    await user.type(within(dialog).getByLabelText('Número'), '305')

    expect(within(dialog).getByText(/Antes era A-303\. Las visitas tendrán que marcar el número nuevo en el citófono\./)).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Identificador')).toHaveTextContent('A-305')
  })

  it('al guardar manda null en lo que se vació (bloque y piso) y nunca organizationId', async () => {
    const user = userEvent.setup()
    renderForm({ mode: 'edit', unit }, 'superadmin')
    const dialog = await screen.findByRole('dialog', { name: 'Editar unidad' })

    expect(within(dialog).queryByRole('combobox', { name: 'Condominio *' })).not.toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('Bloque'))
    await user.clear(within(dialog).getByLabelText('Piso'))
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() =>
      expect(unitApi.updateUnit).toHaveBeenCalledWith({
        id: unit.id,
        formData: { number: '303', block: null, floor: null, type: 'Departamento' },
      }),
    )
    expect(toastMock.success).toHaveBeenCalledWith('Cambios guardados.')
  })

  it('el piso 0 no se pierde al editar', async () => {
    renderForm({ mode: 'edit', unit: makeUnit({ floor: 0, currentFamily: null }) })
    const dialog = await screen.findByRole('dialog', { name: 'Editar unidad' })

    expect(within(dialog).getByLabelText('Piso')).toHaveValue(0)
  })

  it('un tipo antiguo que no está en la lista se conserva como opción elegida', async () => {
    renderForm({ mode: 'edit', unit: makeUnit({ type: 'departamento', currentFamily: null }) })
    const dialog = await screen.findByRole('dialog', { name: 'Editar unidad' })

    expect(within(dialog).getByRole('button', { name: 'departamento' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('otro error del servidor se muestra dentro del formulario', async () => {
    const user = userEvent.setup()
    unitApi.updateUnit.mockRejectedValue(new ApiError('No pudimos guardar la unidad.', 500))
    renderForm({ mode: 'edit', unit })
    const dialog = await screen.findByRole('dialog')

    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No pudimos guardar la unidad.')
  })
})

describe('UnitFormSheet: cambios sin guardar', () => {
  it('sin cambios, Cancelar cierra sin preguntar', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)

    await user.click(await screen.findByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con cambios, Cancelar pregunta; "Seguir editando" conserva lo escrito y "Salir sin guardar" cierra', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await screen.findByRole('dialog', { name: 'Nueva unidad' })
    await user.type(within(dialog).getByLabelText('Número'), '305')

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    const question = screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(question).getByRole('button', { name: 'Seguir editando' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Número')).toHaveValue('305')

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape con cambios también pregunta antes de cerrar', async () => {
    const user = userEvent.setup()
    renderForm(CREATE)
    const dialog = await screen.findByRole('dialog', { name: 'Nueva unidad' })
    await user.type(within(dialog).getByLabelText('Número'), '305')

    await user.keyboard('{Escape}')

    expect(await screen.findByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})
