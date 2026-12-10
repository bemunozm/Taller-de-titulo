import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ME_ID, makeHousehold, makeInvitation, makeMember } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Household as HouseholdSummary } from '@/types/home'
import { FamilyCard } from './FamilyCard'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const HEAD = makeMember({ id: ME_ID, name: 'Ana Rojas', email: null, isHead: true })
const PEDRO = makeMember({ id: 'u2', name: 'Pedro Rojas', email: 'pedro@example.com', isHead: false, status: 'pending' })

const SUMMARY: HouseholdSummary = {
  familyId: 'f1',
  familyName: 'Familia Rojas',
  unit: '14',
  memberCount: 2,
  members: [{ id: 'u1', name: 'Ana Rojas' }],
  canManage: true,
}

function renderCard(props: Partial<React.ComponentProps<typeof FamilyCard>> = {}) {
  const onInvite = vi.fn()
  const onRetry = vi.fn()
  renderWithProviders(
    <FamilyCard
      household={makeHousehold({ headUserId: ME_ID, members: [HEAD, PEDRO], canInvite: true, maxMembers: 6 })}
      loading={false}
      failed={false}
      onRetry={onRetry}
      summary={undefined}
      viewerId={ME_ID}
      isHead
      onInvite={onInvite}
      link={null}
      {...props}
    />,
  )
  return { onInvite, onRetry }
}

describe('FamilyCard (Tu familia)', () => {
  it('con el hogar ya cargado, failed no lo reemplaza por el error', () => {
    renderCard({ failed: true })

    expect(screen.getByRole('list', { name: 'Personas de tu hogar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
  })

  it('sin hogar que mostrar, failed pone el error con Reintentar', async () => {
    const { onRetry } = renderCard({ household: null, failed: true })

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('es la región "Tu familia" con el hogar, la casa y el "N de M personas" del servidor', () => {
    renderCard({ household: makeHousehold({ unit: { identifier: '7', type: 'Casa' }, members: [HEAD, PEDRO], currentMembers: 3, maxMembers: 10 }) })

    const card = screen.getByRole('region', { name: 'Tu familia' })
    expect(within(card).getByText('Familia Rojas')).toBeInTheDocument()
    expect(within(card).getByText('Casa 7')).toBeInTheDocument()
    expect(within(card).getByText('3 de 10 personas')).toBeInTheDocument()
  })

  it('marca "Tú", "Titular" y "Falta activar", y le ofrece reenviar al titular', () => {
    renderCard()

    const members = screen.getByRole('list', { name: 'Personas de tu hogar' })
    const ana = within(members).getByText('Ana Rojas').closest('li') as HTMLElement
    expect(within(ana).getByText('Tú')).toBeInTheDocument()
    expect(within(ana).getByText('Titular')).toBeInTheDocument()
    const pedro = within(members).getByText('Pedro Rojas').closest('li') as HTMLElement
    expect(within(pedro).queryByText('Titular')).not.toBeInTheDocument()
    expect(within(pedro).getByText(/^Falta activar/)).toBeInTheDocument()
    expect(within(pedro).getByRole('button', { name: 'Reenviar el correo a Pedro Rojas' })).toBeInTheDocument()
  })

  it('el titular con permiso ve "Invitar a un familiar" y lo abre', async () => {
    const { onInvite } = renderCard()

    await userEvent.click(screen.getByRole('button', { name: 'Invitar a un familiar' }))
    expect(onInvite).toHaveBeenCalledTimes(1)
  })

  it('quien no es titular no ve "Invitar a un familiar", ni solicitudes, ni "Reenviar"', () => {
    renderCard({
      isHead: false,
      viewerId: PEDRO.id,
      household: makeHousehold({ members: [HEAD, PEDRO], canInvite: false, invitations: [] }),
    })

    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
    expect(screen.queryByText('Solicitudes enviadas')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Reenviar/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('el titular ve sus solicitudes con su estado y puede cancelar las pendientes', () => {
    renderCard({
      household: makeHousehold({
        headUserId: ME_ID,
        members: [HEAD],
        canInvite: true,
        invitations: [makeInvitation(), makeInvitation({ id: 'inv-2', name: 'Luz', status: 'approved', decidedAt: '2026-12-02T10:00:00Z' })],
      }),
    })

    expect(screen.getByRole('list', { name: 'Solicitudes para sumar a tu hogar' })).toBeInTheDocument()
    expect(screen.getByText('Esperando aprobación de la administración')).toBeInTheDocument()
    expect(screen.getByText(/Aprobada: le enviamos un correo/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancelar la solicitud de Pedro Rojas' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancelar la solicitud de Luz' })).not.toBeInTheDocument()
  })

  it('hogar lleno: avisa con el tope, cuenta las solicitudes y no ofrece invitar', () => {
    renderCard({
      household: makeHousehold({ headUserId: ME_ID, members: [HEAD, PEDRO], canInvite: true, currentMembers: 6, maxMembers: 6 }),
    })

    expect(screen.getByRole('status')).toHaveTextContent('Tu hogar ya llegó al máximo de 6 personas, contando las solicitudes pendientes.')
    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
  })

  it('un titular que no puede invitar lo lee, sin botón', () => {
    renderCard({ household: makeHousehold({ headUserId: ME_ID, members: [HEAD], canInvite: false }) })

    expect(screen.getByRole('status')).toHaveTextContent('Por ahora no puedes invitar a más personas. Consulta con la administración.')
    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
  })

  it('un miembro sin nombre ni correo se ve bien, sin línea vacía', () => {
    renderCard({
      isHead: false,
      household: makeHousehold({ members: [makeMember({ id: 'u9', name: 'Rosa Rojas', email: null, isHead: false })] }),
    })

    const row = screen.getByText('Rosa Rojas').closest('li') as HTMLElement
    expect(row.querySelectorAll('p')).toHaveLength(1)
  })

  it('mientras carga muestra siluetas y no afirma nada', () => {
    renderCard({ household: null, loading: true })

    expect(screen.getByText('Cargando tu familia')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Personas de tu hogar' })).not.toBeInTheDocument()
  })

  it('si falla, lo dice dentro de la tarjeta y deja reintentar', async () => {
    const { onRetry } = renderCard({ household: null, failed: true })

    const card = screen.getByRole('region', { name: 'Tu familia' })
    expect(within(card).getByRole('alert')).toHaveTextContent('No pudimos cargar esta parte')
    await userEvent.click(within(card).getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('si el hogar no llega con forma válida, muestra el resumen de Inicio', () => {
    renderCard({ household: null, summary: { ok: true, data: SUMMARY } })

    expect(within(screen.getByRole('region', { name: 'Tu familia' })).getByText('2 personas · tú la administras')).toBeInTheDocument()
  })
})
