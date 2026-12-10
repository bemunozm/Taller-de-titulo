import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MyFamilyCard } from '@/components/resident-dashboard/MyFamilyCard'
import { makeInvitation } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'

const FAMILY = { id: '11111111-1111-4111-8111-111111111111', name: 'Familia Rojas', active: true }

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))
vi.mock('@/api/FamilyAPI', () => ({ cancelHouseholdInvitation: vi.fn() }))

describe('MyFamilyCard (Residente)', () => {
  it('lista al miembro { id, name } sin línea de email vacía', () => {
    renderWithProviders(<MyFamilyCard family={FAMILY} members={[{ id: '22222222-2222-4222-8222-222222222222', name: 'Rosa Rojas' }]} />)

    const name = screen.getByText('Rosa Rojas')
    expect(name.parentElement?.querySelectorAll('p')).toHaveLength(1)
  })
})

describe('MyFamilyCard: titular del hogar', () => {
  const MEMBERS = [
    { id: 'u1', name: 'Camila Rojas', status: 'active' as const },
    { id: 'u2', name: 'Pedro Rojas', status: 'pending' as const },
  ]

  it('marca quién es el titular y quién aún no activa su cuenta', () => {
    renderWithProviders(<MyFamilyCard family={FAMILY} members={MEMBERS} headUserId="u1" />)

    const camila = screen.getByText('Camila Rojas').parentElement as HTMLElement
    expect(within(camila).getByText('Titular')).toBeInTheDocument()
    const pedro = screen.getByText('Pedro Rojas').parentElement as HTMLElement
    expect(within(pedro).queryByText('Titular')).not.toBeInTheDocument()
    expect(within(pedro).getByText('Falta activar')).toBeInTheDocument()
  })

  it('el titular ve "Invitar a un familiar"; quien no lo es, no', async () => {
    const onInvite = vi.fn()
    const { rerender } = renderWithProviders(<MyFamilyCard family={FAMILY} members={MEMBERS} headUserId="u1" onInvite={onInvite} />)

    await userEvent.click(screen.getByRole('button', { name: 'Invitar a un familiar' }))
    expect(onInvite).toHaveBeenCalledTimes(1)

    rerender(<MyFamilyCard family={FAMILY} members={MEMBERS} headUserId="u1" />)
    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
  })
})

describe('MyFamilyCard: solicitudes y tope', () => {
  const MEMBERS = [{ id: 'u1', name: 'Camila Rojas', status: 'active' as const }]

  it('muestra "N de M" con el conteo del servidor y avisa que incluye solicitudes pendientes', () => {
    renderWithProviders(
      <MyFamilyCard family={FAMILY} members={MEMBERS} headUserId="u1" currentMembers={3} maxMembers={10} invitations={[makeInvitation()]} canCancelInvitations />,
    )

    expect(screen.getByText('3 de 10 personas, con solicitudes')).toBeInTheDocument()
  })

  it('el titular ve sus solicitudes con estado y puede cancelar las pendientes', () => {
    renderWithProviders(
      <MyFamilyCard
        family={FAMILY}
        members={MEMBERS}
        headUserId="u1"
        invitations={[makeInvitation(), makeInvitation({ id: 'inv-2', name: 'Luz', status: 'approved', decidedAt: '2026-12-02T10:00:00Z' })]}
        canCancelInvitations
      />,
    )

    expect(screen.getByRole('list', { name: 'Solicitudes para sumar a tu hogar' })).toBeInTheDocument()
    expect(screen.getByText('Esperando aprobación de la administración')).toBeInTheDocument()
    expect(screen.getByText(/Aprobada: le enviamos un correo/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancelar la solicitud de Pedro Rojas' })).toBeInTheDocument()
  })

  it('quien no es titular no ve la sección de solicitudes', () => {
    renderWithProviders(<MyFamilyCard family={FAMILY} members={MEMBERS} headUserId="u1" invitations={[]} />)

    expect(screen.queryByText('Solicitudes enviadas')).not.toBeInTheDocument()
  })

  it('un miembro sin correo (null) se ve bien, sin línea vacía', () => {
    renderWithProviders(<MyFamilyCard family={FAMILY} members={[{ id: 'u2', name: 'Rosa Rojas', email: null }]} />)

    expect(screen.getByText('Rosa Rojas').parentElement?.querySelectorAll('p')).toHaveLength(1)
  })
})
