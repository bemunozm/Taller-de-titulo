import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { Outlet } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Router from '../../router'
import { accessUser } from '@/test/accessUsers'
import { makeSessionUser } from '@/test/onboardingFixtures'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { User } from '@/types/index'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() }, authApi: { post: vi.fn() } }))

const authApi = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('@/api/AuthAPI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/AuthAPI')>()),
  getUser: authApi.getUser,
}))

// Todo lo que no es de la compuerta y haría red, sockets o ruido se reemplaza por un marcador.
vi.mock('@/components/RealtimeConnection', () => ({ RealtimeConnection: () => null }))
vi.mock('@/components/GlobalApprovalDialogs', () => ({ GlobalApprovalDialogs: () => null }))
vi.mock('@/components/AppUpdateNotice', () => ({ AppUpdateNotice: () => null }))
vi.mock('@/components/pwa/PwaRuntime', () => ({ PwaRuntime: () => null }))
vi.mock('@/components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))
vi.mock('@/components/shell/AppShell', () => ({
  AppShell: () => (
    <>
      <p>Armazón de la app</p>
      <Outlet />
    </>
  ),
}))
vi.mock('@/views/ResidentDashboardView', () => ({ ResidentDashboardView: () => <p>Inicio del residente</p> }))
vi.mock('@/views/ProfileView', () => ({ ProfileView: () => <p>Mi perfil restringido</p> }))
vi.mock('@/views/DashboardView', () => ({ DashboardView: () => <p>Panel de administración</p> }))
vi.mock('@/views/DigitalConciergeView', () => ({ DigitalConciergeView: () => <p>Kiosco</p> }))
vi.mock('@/views/LegalRoutes', () => ({
  LegalDocumentRoute: () => <p>Política pública</p>,
  LegalIndexRoute: () => <p>Documentos legales públicos</p>,
}))
vi.mock('@/views/auth/LoginView', () => ({ default: () => <p>Ingreso</p> }))
vi.mock('@/components/onboarding/OnboardingWizard', () => ({ OnboardingWizard: () => <p>Asistente de bienvenida</p> }))

function sessionUser(overrides: Partial<User> = {}): User {
  return {
    ...makeSessionUser({
      onboardingCompletedAt: '2026-12-01T10:00:00.000Z',
      privacyPolicyAcceptedVersion: '4.0',
      currentPrivacyPolicyVersion: '5.0',
      termsAcceptedVersion: '1.0',
      currentTermsVersion: '1.0',
    }),
    roles: accessUser('Residente', ['visits.read']).roles as unknown as User['roles'],
    ...overrides,
  }
}

function adminUser(overrides: Partial<User> = {}): User {
  return sessionUser({ roles: accessUser('Administrador', ['admin.dashboard']).roles as unknown as User['roles'], ...overrides })
}

function renderAt(path: string) {
  window.history.pushState({}, '', path)
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Router />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  authApi.getUser.mockResolvedValue(sessionUser())
})

describe('compuerta de la política (StackedLayout)', () => {
  it('manda a /policy-update a quien no aceptó la vigente, desde cualquier ruta protegida, y guarda el destino', async () => {
    renderAt('/settings/users?view=face')

    expect(await screen.findByRole('heading', { level: 1, name: 'Actualizamos la política de privacidad' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/policy-update')
    expect((window.history.state as { usr?: { from?: string } } | null)?.usr?.from).toBe('/settings/users?view=face')
    expect(screen.queryByText('Armazón de la app')).not.toBeInTheDocument()
  })

  it('no hace bucle: en /policy-update se queda y no se monta el armazón', async () => {
    renderAt('/policy-update')

    expect(await screen.findByRole('heading', { level: 1, name: 'Actualizamos la política de privacidad' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.pathname).toBe('/policy-update'))
    expect(authApi.getUser).toHaveBeenCalled()
  })

  it('quien ya aceptó la vigente entra normal a la ruta protegida', async () => {
    authApi.getUser.mockResolvedValue(adminUser({ privacyPolicyAcceptedVersion: '5.0' }))
    renderAt('/dashboard')

    expect(await screen.findByText('Panel de administración')).toBeInTheDocument()
    expect(screen.getByText('Armazón de la app')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('si la sesión no trae la versión vigente no bloquea a nadie', async () => {
    authApi.getUser.mockResolvedValue(adminUser({ currentPrivacyPolicyVersion: undefined }))
    renderAt('/dashboard')

    expect(await screen.findByText('Panel de administración')).toBeInTheDocument()
  })

  it('el personal con la política pendiente NUNCA se redirige: entra a su panel (el aviso lo da la franja del armazón)', async () => {
    authApi.getUser.mockResolvedValue(adminUser())
    renderAt('/dashboard')

    expect(await screen.findByText('Panel de administración')).toBeInTheDocument()
    expect(screen.getByText('Armazón de la app')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('el residente con la política pendiente puede entrar a Mi perfil (ver o borrar sus datos), y solo ahí', async () => {
    renderAt('/my-profile#privacidad')

    expect(await screen.findByText('Mi perfil restringido')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/my-profile')
    expect(screen.getByText('Armazón de la app')).toBeInTheDocument()
  })

  it('si la política está al día pero faltan los términos de uso, también manda a /policy-update', async () => {
    authApi.getUser.mockResolvedValue(sessionUser({ privacyPolicyAcceptedVersion: '5.0', termsAcceptedVersion: null }))
    renderAt('/settings/users')

    // La política no cambió: la pantalla habla solo de las condiciones de uso.
    expect(await screen.findByRole('heading', { level: 1, name: 'Actualizamos las condiciones de uso' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/policy-update')
  })

  it('si los términos suben de versión, quien aceptó la anterior vuelve a /policy-update', async () => {
    authApi.getUser.mockResolvedValue(sessionUser({ privacyPolicyAcceptedVersion: '5.0', currentTermsVersion: '2.0' }))
    renderAt('/settings/users')

    expect(await screen.findByRole('heading', { level: 1, name: 'Actualizamos las condiciones de uso' })).toBeInTheDocument()
  })

  it('si la sesión no informa los términos (respuesta vieja) no bloquea a nadie por ellos', async () => {
    authApi.getUser.mockResolvedValue(
      adminUser({ privacyPolicyAcceptedVersion: '5.0', termsAcceptedVersion: undefined, currentTermsVersion: undefined }),
    )
    renderAt('/dashboard')

    expect(await screen.findByText('Panel de administración')).toBeInTheDocument()
  })

  it('las rutas públicas no se tocan, aunque la sesión deba aceptar la política', async () => {
    renderAt('/privacy-policy')
    expect(await screen.findByText('Política pública')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/privacy-policy')
  })

  it('los términos y el índice legal tampoco se tocan', async () => {
    renderAt('/legal/terminos')
    expect(await screen.findByText('Política pública')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/legal/terminos')
  })

  it('el kiosco no se toca', async () => {
    renderAt('/digital-concierge')
    expect(await screen.findByText('Kiosco')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/digital-concierge')
  })

  it('el login no se toca', async () => {
    renderAt('/auth/login')
    expect(await screen.findByText('Ingreso')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/auth/login')
  })

  it('el residente con el asistente pendiente va a su asistente, no a la pantalla de la política', async () => {
    authApi.getUser.mockResolvedValue(
      sessionUser({ onboardingCompletedAt: null, roles: accessUser('Residente', ['visits.read']).roles as unknown as User['roles'] }),
    )
    renderAt('/resident')

    expect(await screen.findByText('Asistente de bienvenida')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/welcome')
  })
})
