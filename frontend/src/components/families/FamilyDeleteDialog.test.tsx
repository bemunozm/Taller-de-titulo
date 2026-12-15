import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeFamily } from '@/test/householdFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Family, UpdateFamilyPayload } from '@/types/index'
import { describeDeleteEffect } from '@/helpers/familyDisplay'
import { FamilyDeleteDialog } from './FamilyDeleteDialog'

const familyApi = vi.hoisted(() => ({
  deleteFamily: vi.fn<(id: string) => Promise<void>>(),
  updateFamily: vi.fn<(variables: { id: string; formData: UpdateFamilyPayload }) => Promise<Family>>(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))
const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const onClose = vi.fn()
const onDeleted = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  familyApi.deleteFamily.mockResolvedValue(undefined)
  familyApi.updateFamily.mockResolvedValue(makeFamily())
})

function renderDialog(canUpdate = true, family = makeFamily()) {
  return renderWithProviders(<FamilyDeleteDialog family={family} memberCount={4} onClose={onClose} onDeleted={onDeleted} canUpdate={canUpdate} />)
}

describe('describeDeleteEffect', () => {
  it('dice lo que pasa según tenga unidad y personas', () => {
    expect(describeDeleteEffect('Casa 14', 4)).toBe(
      'Deja la unidad Casa 14 y sus 4 personas quedan sin familia. Sus visitas y el historial se conservan. Podrás restaurarla desde "Eliminadas".',
    )
    expect(describeDeleteEffect(null, 1)).toMatch(/^Sus 1 persona quedan sin familia\./)
    expect(describeDeleteEffect('A-1', 0)).toMatch(/^Deja la unidad A-1\./)
    expect(describeDeleteEffect(null, 0)).toBe('Sus visitas y el historial se conservan. Podrás restaurarla desde "Eliminadas".')
  })
})

describe('FamilyDeleteDialog', () => {
  it('explica y elimina', async () => {
    const user = userEvent.setup()
    renderDialog()

    const dialog = await screen.findByRole('dialog', { name: '¿Eliminar la familia Familia Rojas Pérez?' })
    expect(within(dialog).getByText(/Deja la unidad Casa 14 y sus 4 personas quedan sin familia/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(familyApi.deleteFamily).toHaveBeenCalledWith(makeFamily().id))
    await waitFor(() => expect(onDeleted).toHaveBeenCalled())
    expect(onClose).toHaveBeenCalled()
  })

  it('ofrece "Mejor desactivarla" y la desactiva sin eliminar', async () => {
    const user = userEvent.setup()
    renderDialog()

    await user.click(await screen.findByRole('button', { name: 'Mejor desactivarla' }))

    await waitFor(() => expect(familyApi.updateFamily).toHaveBeenCalledWith({ id: makeFamily().id, formData: { active: false } }))
    expect(familyApi.deleteFamily).not.toHaveBeenCalled()
  })

  it('sin permiso para editar no ofrece desactivarla', async () => {
    renderDialog(false)

    await screen.findByRole('dialog')
    expect(screen.queryByRole('button', { name: 'Mejor desactivarla' })).not.toBeInTheDocument()
  })

  it('un error se muestra dentro del diálogo y no cierra', async () => {
    const user = userEvent.setup()
    familyApi.deleteFamily.mockRejectedValue(new ApiError('No pudimos eliminar la familia.', 500))
    renderDialog()

    await user.click(await screen.findByRole('button', { name: 'Eliminar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos eliminar la familia.')
    expect(onClose).not.toHaveBeenCalled()
  })
})
