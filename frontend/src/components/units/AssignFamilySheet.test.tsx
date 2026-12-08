import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeAvailableUnit, makeFamily, makeFamilyPage, UNIT_B_ID } from '@/test/householdFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Family, FamilyPage, ListFamiliesParams, UpdateFamilyPayload } from '@/types/index'
import { AssignFamilySheet } from './AssignFamilySheet'

const familyApi = vi.hoisted(() => ({
  listFamilies: vi.fn<(params?: ListFamiliesParams) => Promise<FamilyPage>>(),
  updateFamily: vi.fn<(variables: { id: string; formData: UpdateFamilyPayload }) => Promise<Family>>(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))
const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const FUENTES = makeFamily({ id: '44444444-4444-4444-8444-444444444444', name: 'Familia Fuentes', unit: null, memberCount: 1, memberPreview: [{ id: 'f1', name: 'Rosa Fuentes' }] })
const MELLA = makeFamily({ id: '45555555-5555-4555-8555-555555555555', name: 'Familia Mella', unit: null, active: false })
const onClose = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  familyApi.listFamilies.mockResolvedValue(makeFamilyPage([FUENTES, MELLA]))
  familyApi.updateFamily.mockResolvedValue(FUENTES)
})

describe('AssignFamilySheet', () => {
  it('lista familias sin unidad activas (no las desactivadas) y asigna enviando unitId', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AssignFamilySheet unit={makeAvailableUnit()} onClose={onClose} />)

    const dialog = await screen.findByRole('dialog', { name: 'Asignar una familia' })
    const list = await within(dialog).findByRole('list', { name: 'Familias sin unidad' })
    expect(within(list).getByText('Familia Fuentes')).toBeInTheDocument()
    expect(within(list).queryByText('Familia Mella')).not.toBeInTheDocument()
    expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'without-unit', search: undefined, limit: 50, page: 1 })
    await user.click(within(list).getByRole('button', { name: 'Asignar a Familia Fuentes' }))

    await waitFor(() => expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: FUENTES.id, formData: { unitId: UNIT_B_ID } }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Familia Fuentes ahora vive en A-201.'))
    expect(onClose).toHaveBeenCalled()
  })

  it('un error del servidor se muestra dentro de la hoja y no cierra', async () => {
    const user = userEvent.setup()
    familyApi.updateFamily.mockRejectedValue(new ApiError('La unidad A-201 está desactivada. Actívala antes de asignarle una familia.', 409))
    renderWithProviders(<AssignFamilySheet unit={makeAvailableUnit()} onClose={onClose} />)

    await user.click(await screen.findByRole('button', { name: 'Asignar a Familia Fuentes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Actívala antes de asignarle una familia')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('AssignFamilySheet: familias activas sin unidad', () => {
  const inactive = (index: number) => makeFamily({ id: `4a${String(index).padStart(6, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, name: `Familia Inactiva ${index}`, unit: null, active: false })

  it('si una página trae solo desactivadas sigue con la siguiente hasta encontrar activas', async () => {
    familyApi.listFamilies.mockImplementation(async (params) =>
      params?.page === 2
        ? makeFamilyPage([FUENTES], { total: 3, page: 2 })
        : makeFamilyPage([inactive(1), inactive(2)], { total: 3, page: 1 }),
    )
    renderWithProviders(<AssignFamilySheet unit={makeAvailableUnit()} onClose={onClose} />)

    const list = await screen.findByRole('list', { name: 'Familias sin unidad' })
    expect(within(list).getByText('Familia Fuentes')).toBeInTheDocument()
    expect(within(list).queryByText(/Inactiva/)).not.toBeInTheDocument()
    expect(familyApi.listFamilies).toHaveBeenCalledWith({ status: 'without-unit', search: undefined, limit: 50, page: 2 })
  })

  it('"Ver más" pide la página siguiente cuando ya hay activas a la vista', async () => {
    const user = userEvent.setup()
    const OTRA = makeFamily({ id: '46666666-6666-4666-8666-666666666666', name: 'Familia Otra', unit: null })
    familyApi.listFamilies.mockImplementation(async (params) =>
      params?.page === 2 ? makeFamilyPage([OTRA], { total: 2, page: 2 }) : makeFamilyPage([FUENTES], { total: 2, page: 1 }),
    )
    renderWithProviders(<AssignFamilySheet unit={makeAvailableUnit()} onClose={onClose} />)

    await screen.findByText('Familia Fuentes')
    expect(familyApi.listFamilies).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Ver más' }))

    expect(await screen.findByText('Familia Otra')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })

  it('si todas son desactivadas y no hay más páginas, lo dice', async () => {
    familyApi.listFamilies.mockResolvedValue(makeFamilyPage([inactive(1)]))
    renderWithProviders(<AssignFamilySheet unit={makeAvailableUnit()} onClose={onClose} />)

    expect(await screen.findByText('No hay familias sin unidad. Puedes crear una nueva.')).toBeInTheDocument()
  })
})
