import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeInvitation } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { CancelInvitationResult } from '@/types/household'
import { HouseholdInvitationsList } from './HouseholdInvitationsList'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const familyApi = vi.hoisted(() => ({
  cancelHouseholdInvitation: vi.fn<(id: string) => Promise<CancelInvitationResult>>(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)

beforeEach(() => {
  vi.clearAllMocks()
  familyApi.cancelHouseholdInvitation.mockResolvedValue({ id: 'inv-1', decidedAt: '2026-12-09T10:00:00Z' })
})

describe('HouseholdInvitationsList', () => {
  it('no pinta nada si no hay solicitudes', () => {
    const { container } = renderWithProviders(<HouseholdInvitationsList invitations={[]} canCancel />)

    expect(container).toBeEmptyDOMElement()
  })

  it('cuenta en palabras claras en qué quedó cada solicitud', () => {
    renderWithProviders(
      <HouseholdInvitationsList
        canCancel
        invitations={[
          makeInvitation({ id: 'a', name: 'Pedro Rojas' }),
          makeInvitation({ id: 'b', name: 'Luz Rojas', status: 'approved', decidedAt: '2026-12-02T10:00:00Z' }),
          makeInvitation({ id: 'c', name: 'Ana Soto', status: 'rejected', decidedAt: '2026-12-03T10:00:00Z', rejectionReason: 'Ya tiene cuenta en otro hogar' }),
        ]}
      />,
    )

    const list = screen.getByRole('list', { name: 'Solicitudes para sumar a tu hogar' })
    const row = (name: string) => within(list).getByText(name).closest('li') as HTMLElement
    expect(within(row('Pedro Rojas')).getByText('Esperando aprobación de la administración')).toBeInTheDocument()
    expect(within(row('Luz Rojas')).getByText(/Aprobada: le enviamos un correo para activar su cuenta/)).toBeInTheDocument()
    expect(within(row('Ana Soto')).getByText(/Rechazada: Ya tiene cuenta en otro hogar/)).toBeInTheDocument()
    expect(screen.getByText('1 espera respuesta')).toBeInTheDocument()
  })

  it('las canceladas y las vencidas se leen como tales, y las pendientes van primero', () => {
    renderWithProviders(
      <HouseholdInvitationsList
        canCancel
        invitations={[
          makeInvitation({ id: 'x', name: 'Cancelada Uno', status: 'cancelled', decidedAt: '2026-12-05T10:00:00Z' }),
          makeInvitation({ id: 'y', name: 'Vencida Dos', status: 'expired', decidedAt: '2026-12-06T10:00:00Z' }),
          makeInvitation({ id: 'z', name: 'Pendiente Tres' }),
        ]}
      />,
    )

    const names = within(screen.getByRole('list', { name: 'Solicitudes para sumar a tu hogar' }))
      .getAllByRole('listitem')
      .map((item) => item.querySelector('p')?.textContent)
    expect(names).toEqual(['Pendiente Tres', 'Vencida Dos', 'Cancelada Uno'])
    expect(screen.getByText('Cancelada por ti')).toBeInTheDocument()
    expect(screen.getByText(/Venció sin respuesta/)).toBeInTheDocument()
  })

  it('se ve bien sin correo (cuenta depurada o dato vacío)', () => {
    renderWithProviders(<HouseholdInvitationsList canCancel invitations={[makeInvitation({ name: 'Dato eliminado', email: '' })]} />)

    expect(screen.getByText('Dato eliminado')).toBeInTheDocument()
    expect(screen.queryByText('@')).not.toBeInTheDocument()
  })

  it('solo el titular ve "Cancelar solicitud"', () => {
    renderWithProviders(<HouseholdInvitationsList canCancel={false} invitations={[makeInvitation()]} />)

    expect(screen.queryByRole('button', { name: /Cancelar/ })).not.toBeInTheDocument()
  })

  it('cancelar pide confirmación y no llama al servidor hasta confirmar', async () => {
    const user = userEvent.setup()
    renderWithProviders(<HouseholdInvitationsList canCancel invitations={[makeInvitation()]} />)

    await user.click(screen.getByRole('button', { name: 'Cancelar la solicitud de Pedro Rojas' }))
    expect(await screen.findByRole('heading', { name: '¿Cancelar la solicitud de Pedro Rojas?' })).toBeInTheDocument()
    expect(familyApi.cancelHouseholdInvitation).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Volver' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: /¿Cancelar la solicitud/ })).not.toBeInTheDocument())
    expect(familyApi.cancelHouseholdInvitation).not.toHaveBeenCalled()
  })

  it('al confirmar cancela, avisa y refresca el hogar', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderWithProviders(<HouseholdInvitationsList canCancel invitations={[makeInvitation()]} />)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Cancelar la solicitud de Pedro Rojas' }))
    await user.click(await screen.findByRole('button', { name: 'Cancelar solicitud' }))

    await waitFor(() => expect(familyApi.cancelHouseholdInvitation).toHaveBeenCalledWith('inv-1'))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Cancelaste la solicitud de Pedro Rojas.'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['family', 'mine'] })
  })

  it('si la administración ya la había resuelto (409) lo dice dentro del diálogo y refresca igual', async () => {
    familyApi.cancelHouseholdInvitation.mockRejectedValue(new ApiError('Esa solicitud ya no está pendiente, así que no se puede cancelar.', 409))
    const user = userEvent.setup()
    const { queryClient } = renderWithProviders(<HouseholdInvitationsList canCancel invitations={[makeInvitation()]} />)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Cancelar la solicitud de Pedro Rojas' }))
    await user.click(await screen.findByRole('button', { name: 'Cancelar solicitud' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Esa solicitud ya no está pendiente')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['family', 'mine'] })
  })

  it('las resueltas más antiguas quedan tras "Ver anteriores"', async () => {
    const user = userEvent.setup()
    const resolved = ['a', 'b', 'c', 'd', 'e'].map((id, index) =>
      makeInvitation({ id, name: `Persona ${id}`, status: 'cancelled', createdAt: `2026-11-0${index + 1}T10:00:00Z`, decidedAt: `2026-11-0${index + 1}T12:00:00Z` }),
    )
    renderWithProviders(<HouseholdInvitationsList canCancel invitations={resolved} />)

    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    const toggle = screen.getByRole('button', { name: 'Ver anteriores (2)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)

    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Ver menos' })).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('HouseholdInvitationsList: successFeedback="none" (asistente de bienvenida)', () => {
  it('cancelar se confirma en una línea de la lista, sin aviso flotante', async () => {
    const user = userEvent.setup()
    renderWithProviders(<HouseholdInvitationsList canCancel successFeedback="none" invitations={[makeInvitation()]} />)

    await user.click(screen.getByRole('button', { name: 'Cancelar la solicitud de Pedro Rojas' }))
    await user.click(await screen.findByRole('button', { name: 'Cancelar solicitud' }))

    expect(await screen.findByText('Cancelaste la solicitud de Pedro Rojas.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Cancelaste la solicitud de Pedro Rojas.')
    expect(toastMock.success).not.toHaveBeenCalled()
  })
})
