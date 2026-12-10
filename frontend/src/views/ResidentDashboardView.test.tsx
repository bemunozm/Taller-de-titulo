import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceSignals } from '@/helpers/onboarding'
import { dismissedReminderKey } from '@/helpers/onboarding'
import { FAMILY_ID, ME_ID, makeHousehold, makeInvitation, makeMember } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import ResidentDashboardView from './ResidentDashboardView'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const session = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: session.user, isLoading: false }) }))
vi.mock('@/hooks/useNotifications', () => ({ useNotifications: () => ({ unreadCount: 0 }) }))
vi.mock('@/components/auth/Protected', () => ({ Protected: () => null }))

// Las tarjetas de visitas, vehículos y actividad tienen sus propias pruebas.
vi.mock('@/components/resident-dashboard/MyVisitsCard', () => ({ MyVisitsCard: () => null }))
vi.mock('@/components/resident-dashboard/MyVehicleActivityCard', () => ({ MyVehicleActivityCard: () => null }))
vi.mock('@/components/resident-dashboard/QuickActionsPanel', () => ({ QuickActionsPanel: () => null }))
vi.mock('@/components/resident-dashboard/MyRecentActivityCard', () => ({ MyRecentActivityCard: () => null }))

const deviceState = vi.hoisted(() => ({ signals: { installed: true, notifications: 'active' } as unknown }))
vi.mock('@/hooks/useDeviceSignals', () => ({ useDeviceSignals: () => deviceState.signals }))

const api = vi.hoisted(() => ({
  getVisits: vi.fn(),
  getVehicles: vi.fn(),
  listPlateDetections: vi.fn(),
  getMyFamily: vi.fn(),
  cancelHouseholdInvitation: vi.fn(),
  inviteFamilyMember: vi.fn(),
  resendFamilyMemberActivation: vi.fn(),
}))
vi.mock('@/api/VisitAPI', () => ({ getVisits: api.getVisits }))
vi.mock('@/api/VehicleAPI', () => ({ getVehicles: api.getVehicles }))
vi.mock('@/api/DetectionsAPI', () => ({ listPlateDetections: api.listPlateDetections }))
// Solo `getMyFamily`: el panel ya no consulta `GET /families/:id` (una sola fuente para el hogar).
vi.mock('@/api/FamilyAPI', () => ({
  getMyFamily: api.getMyFamily,
  cancelHouseholdInvitation: api.cancelHouseholdInvitation,
  inviteFamilyMember: api.inviteFamilyMember,
  resendFamilyMemberActivation: api.resendFamilyMemberActivation,
}))

function setSession(overrides: Record<string, unknown> = {}) {
  session.user = {
    id: ME_ID,
    name: 'Ana Rojas',
    phone: '+56912345678',
    isHouseholdHead: false,
    family: { id: FAMILY_ID, name: 'Familia Rojas', active: true, unit: { id: 'un1', identifier: 'Casa 14', type: 'Casa', number: '14' } },
    ...overrides,
  }
}

const HEAD_ONLY = makeHousehold({ headUserId: ME_ID, canInvite: true, members: [makeMember({ id: ME_ID, name: 'Ana Rojas', email: null, isHead: true })] })

function renderDashboard(route = '/resident') {
  return renderWithProviders(<ResidentDashboardView />, { route })
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  setSession()
  deviceState.signals = { installed: true, notifications: 'active' } satisfies DeviceSignals
  api.getVisits.mockResolvedValue([])
  api.getVehicles.mockResolvedValue([{ id: 'v1', plate: 'ABCD12' }])
  api.listPlateDetections.mockResolvedValue([])
  api.getMyFamily.mockResolvedValue(makeHousehold())
})

describe('Panel del residente: una sola fuente para el hogar', () => {
  it('lee el hogar de GET /families/mine y muestra sus miembros y el "N de M" del servidor', async () => {
    api.getMyFamily.mockResolvedValue(makeHousehold({ currentMembers: 3, maxMembers: 10 }))
    renderDashboard()

    expect(await screen.findByText('Camila Rojas')).toBeInTheDocument()
    expect(screen.getByText('3 de 10 personas')).toBeInTheDocument()
    expect(api.getMyFamily).toHaveBeenCalledTimes(1)
  })
})

describe('Panel del residente: ?household=1 (la notificación con la decisión de una solicitud)', () => {
  it('lleva el foco a la tarjeta del hogar y la resalta un momento', async () => {
    setSession({ isHouseholdHead: true })
    api.getMyFamily.mockResolvedValue(
      makeHousehold({ headUserId: ME_ID, canInvite: true, invitations: [makeInvitation({ id: 'i1', name: 'Luz Rojas', status: 'approved', decidedAt: '2026-12-09T10:00:00Z' })] }),
    )
    renderDashboard('/resident?household=1')

    const region = await screen.findByLabelText('Mi hogar')
    await waitFor(() => expect(region).toHaveFocus())
    expect(region).toHaveClass('ring-2')
    expect(await screen.findByText(/Aprobada: le enviamos un correo para activar su cuenta/)).toBeInTheDocument()
  })

  it('sin el parámetro no le quita el foco a la página', async () => {
    renderDashboard('/resident')

    const region = await screen.findByLabelText('Mi hogar')
    await screen.findByText('Camila Rojas')
    expect(region).not.toHaveFocus()
    expect(region).not.toHaveClass('ring-2')
  })
})

describe('Panel del residente: solicitudes del titular', () => {
  it('el titular ve sus solicitudes en la tarjeta y puede cancelar las pendientes', async () => {
    setSession({ isHouseholdHead: true })
    api.getMyFamily.mockResolvedValue(
      makeHousehold({ headUserId: ME_ID, canInvite: true, invitations: [makeInvitation({ id: 'i1', name: 'Luz Rojas' })] }),
    )
    renderDashboard()

    expect(await screen.findByRole('button', { name: 'Cancelar la solicitud de Luz Rojas' })).toBeInTheDocument()
  })

  it('quien no es titular no ve solicitudes ni "Invitar a un familiar"', async () => {
    renderDashboard()

    await screen.findByText('Camila Rojas')
    expect(screen.queryByText('Solicitudes enviadas')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
  })
})

describe('Panel del residente: recordatorios', () => {
  it('el titular sin nadie más en su hogar ni solicitudes ve "Invita a tu familia"', async () => {
    setSession({ isHouseholdHead: true })
    api.getMyFamily.mockResolvedValue(HEAD_ONLY)
    renderDashboard()

    expect(await screen.findByText('Invita a tu familia')).toBeInTheDocument()
  })

  it('deja de recordarlo si hay una solicitud pendiente', async () => {
    setSession({ isHouseholdHead: true })
    api.getMyFamily.mockResolvedValue(
      makeHousehold({ headUserId: ME_ID, canInvite: true, members: HEAD_ONLY.members, invitations: [makeInvitation()] }),
    )
    renderDashboard()

    await screen.findByText('Solicitudes enviadas')
    expect(screen.queryByText('Invita a tu familia')).not.toBeInTheDocument()
  })

  it('deja de recordarlo si ya hay otro miembro vigente además del titular', async () => {
    setSession({ isHouseholdHead: true })
    api.getMyFamily.mockResolvedValue(
      makeHousehold({
        headUserId: ME_ID,
        canInvite: true,
        members: [makeMember({ id: ME_ID, isHead: true }), makeMember({ id: 'otro', name: 'Pedro', isHead: false, status: 'pending', email: null })],
      }),
    )
    renderDashboard()

    await screen.findByText('Pedro')
    expect(screen.queryByText('Invita a tu familia')).not.toBeInTheDocument()
  })

  it('"Agrega tu teléfono": solo al titular y se puede descartar para siempre (por usuario)', async () => {
    setSession({ isHouseholdHead: true, phone: null })
    api.getMyFamily.mockResolvedValue(makeHousehold())
    const user = userEvent.setup()
    const { unmount } = renderDashboard()

    expect(await screen.findByText('Agrega tu teléfono')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Descartar: Agrega tu teléfono' }))

    expect(screen.queryByText('Agrega tu teléfono')).not.toBeInTheDocument()
    expect(window.localStorage.getItem(dismissedReminderKey(ME_ID, 'phone'))).toBe('1')

    // Al volver, sigue descartado.
    unmount()
    renderDashboard()
    await screen.findByText('Camila Rojas')
    expect(screen.queryByText('Agrega tu teléfono')).not.toBeInTheDocument()
  })

  it('quien no es titular no recibe el recordatorio del teléfono (es opcional)', async () => {
    setSession({ isHouseholdHead: false, phone: null })
    renderDashboard()

    await screen.findByText('Camila Rojas')
    expect(screen.queryByText('Agrega tu teléfono')).not.toBeInTheDocument()
  })

  it('"Instala Vigilia y activa los avisos" sale según lo que dice el navegador y lleva a Dónde recibo avisos', async () => {
    deviceState.signals = { installed: false, notifications: 'pending' } satisfies DeviceSignals
    renderDashboard()

    const reminder = await screen.findByRole('link', { name: 'Activar: Instala Vigilia y activa los avisos' })
    expect(reminder).toHaveAttribute('href', '/profile/notifications/devices')
  })

  it('con los avisos activos no recuerda instalar nada', async () => {
    renderDashboard()
    await screen.findByText('Camila Rojas')
    expect(screen.queryByText('Instala Vigilia y activa los avisos')).not.toBeInTheDocument()
  })

  it('si los avisos no están disponibles en el equipo no es un pendiente', async () => {
    deviceState.signals = { installed: false, notifications: 'unavailable' } satisfies DeviceSignals
    renderDashboard()

    await screen.findByText('Camila Rojas')
    expect(screen.queryByText('Instala Vigilia y activa los avisos')).not.toBeInTheDocument()
    const region = screen.queryByText('Para terminar de configurar tu cuenta')
    expect(region).not.toBeInTheDocument()
  })
})
