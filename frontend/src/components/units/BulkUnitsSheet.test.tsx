import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeUnit } from '@/test/householdFixtures'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { BulkUnitsResult, CondominiumOption, CreateBulkUnitsPayload } from '@/types/index'
import { BulkUnitsSheet } from './BulkUnitsSheet'

const unitApi = vi.hoisted(() => ({
  createBulkUnits: vi.fn<(payload: CreateBulkUnitsPayload) => Promise<BulkUnitsResult>>(),
}))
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

const onClose = vi.fn()

function renderSheet(role: HouseholdRoleKey = 'admin') {
  roleState.role = role
  return renderWithProviders(<BulkUnitsSheet open onClose={onClose} />)
}

async function fillRange(dialog: HTMLElement, from: string, to: string) {
  const user = userEvent.setup()
  await user.type(within(dialog).getByLabelText('Desde'), from)
  await user.type(within(dialog).getByLabelText('Hasta'), to)
  return user
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  unitApi.createBulkUnits.mockResolvedValue({ created: [makeUnit()], skipped: [], total: 1 })
})

describe('BulkUnitsSheet', () => {
  it('muestra los identificadores que se crearán, el máximo y el botón con la cantidad', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog', { name: 'Crear varias unidades' })

    await fillRange(dialog, '101', '112')
    await userEvent.setup().type(within(dialog).getByLabelText('Bloque'), 'b')

    expect(within(dialog).getByText('Se crearán 12 unidades')).toBeInTheDocument()
    expect(within(dialog).getByText('Máximo 1.000 a la vez')).toBeInTheDocument()
    const chips = within(within(dialog).getByRole('list', { name: 'Identificadores que se crearán' })).getAllByRole('listitem')
    expect(chips.map((chip) => chip.textContent)).toEqual(['B-101', 'B-102', 'B-103', 'B-104', 'B-105', 'B-106', 'B-107', 'B-108', 'y 4 más'])
    expect(within(dialog).getByRole('button', { name: 'Crear 12 unidades' })).toBeInTheDocument()
  })

  it('un rango que se pasa de 1.000 lo avisa y no envía', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog')

    const user = await fillRange(dialog, '1', '1001')

    expect(within(dialog).getByText('El rango no puede exceder 1.000 unidades.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Crear unidades' }))
    expect(unitApi.createBulkUnits).not.toHaveBeenCalled()
  })

  it('con el inicial mayor que el final lo dice', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog')

    await fillRange(dialog, '20', '10')

    expect(within(dialog).getByText('El número inicial debe ser menor o igual al final.')).toBeInTheDocument()
  })

  it('envía el rango con bloque, piso negativo, tipo y el interruptor "activas" apagado', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog')

    const user = await fillRange(dialog, '1', '3')
    await user.type(within(dialog).getByLabelText('Bloque'), 'e')
    fireEvent.change(within(dialog).getByLabelText('Piso'), { target: { value: '-1' } })
    await user.click(within(dialog).getByRole('button', { name: 'Estacionamiento' }))
    await user.click(within(dialog).getByRole('switch', { name: 'Crear las unidades activas' }))
    expect(within(dialog).getByText('Las unidades se crean desactivadas.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Crear 3 unidades' }))

    await waitFor(() =>
      expect(unitApi.createBulkUnits).toHaveBeenCalledWith({
        numberFrom: 1,
        numberTo: 3,
        active: false,
        block: 'e',
        floor: -1,
        type: 'Estacionamiento',
      }),
    )
  })

  it('el resultado se queda en pantalla con cuántas se crearon y cuáles se saltaron', async () => {
    unitApi.createBulkUnits.mockResolvedValue({
      created: new Array(9).fill(makeUnit()),
      skipped: ['B-104', 'B-105', 'B-110'],
      total: 12,
    })
    renderSheet()
    const dialog = await screen.findByRole('dialog')

    const user = await fillRange(dialog, '101', '112')
    await user.click(within(dialog).getByRole('button', { name: 'Crear 12 unidades' }))

    const result = await within(dialog).findByRole('status')
    expect(result).toHaveTextContent('Se crearon 9 unidades')
    expect(result).toHaveTextContent('3 ya existían y se saltaron: B-104, B-105 y B-110.')
    // No desaparece solo: sigue hasta que la persona lo cierre.
    await new Promise((resolve) => window.setTimeout(resolve, 200))
    expect(within(dialog).getByRole('status')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Listo' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('"Crear más" vuelve a un formulario vacío', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog')

    const user = await fillRange(dialog, '1', '2')
    await user.click(within(dialog).getByRole('button', { name: 'Crear 2 unidades' }))
    await user.click(await within(dialog).findByRole('button', { name: 'Crear más' }))

    expect(within(dialog).getByLabelText('Desde')).toHaveValue('')
  })

  it('un error del servidor se muestra dentro de la hoja', async () => {
    unitApi.createBulkUnits.mockRejectedValue(new ApiError('El rango no puede exceder 1000 unidades', 400))
    renderSheet()
    const dialog = await screen.findByRole('dialog')

    const user = await fillRange(dialog, '1', '5')
    await user.click(within(dialog).getByRole('button', { name: 'Crear 5 unidades' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('El rango no puede exceder 1000 unidades')
  })

  it('el super administrador elige el condominio (obligatorio) y viaja en el payload', async () => {
    renderSheet('superadmin')
    const dialog = await screen.findByRole('dialog')

    const user = await fillRange(dialog, '1', '2')
    await user.click(within(dialog).getByRole('button', { name: 'Crear 2 unidades' }))
    expect(await within(dialog).findByText('Selecciona el condominio')).toBeInTheDocument()
    expect(unitApi.createBulkUnits).not.toHaveBeenCalled()

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Condominio *' }), 'San Lorenzo')
    await user.click(within(dialog).getByRole('button', { name: 'Crear 2 unidades' }))
    await waitFor(() =>
      expect(unitApi.createBulkUnits).toHaveBeenCalledWith({
        numberFrom: 1,
        numberTo: 2,
        active: true,
        organizationId: '51111111-1111-4111-8111-111111111111',
      }),
    )
  })
})

describe('BulkUnitsSheet: cambios sin guardar', () => {
  it('sin cambios, Cancelar cierra sin preguntar', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.click(await screen.findByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con un rango escrito, Cancelar y Escape preguntan; "Salir sin guardar" cierra', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog', { name: 'Crear varias unidades' })
    const user = await fillRange(dialog, '101', '112')

    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Seguir editando' }))
    expect(within(dialog).getByLabelText('Desde')).toHaveValue('101')
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()

    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('con el resultado en pantalla ya no queda nada por guardar: "Listo" cierra sin preguntar', async () => {
    renderSheet()
    const dialog = await screen.findByRole('dialog', { name: 'Crear varias unidades' })
    const user = await fillRange(dialog, '101', '101')
    await user.click(within(dialog).getByRole('button', { name: 'Crear 1 unidad' }))

    await user.click(await within(dialog).findByRole('button', { name: 'Listo' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})
