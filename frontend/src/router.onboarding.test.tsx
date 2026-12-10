import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { ThemeProvider } from '@/components/ThemeProvider'
import Router from './router'

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: { message: 'x' } }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const axiosMock = vi.hoisted(() => {
  const api = vi.fn()
  return { api, authApi: { get: vi.fn(), post: vi.fn() } }
})
vi.mock('@/lib/axios', () => ({
  default: Object.assign(axiosMock.api, { get: vi.fn(), post: vi.fn(), request: vi.fn() }),
  authApi: axiosMock.authApi,
}))

vi.mock('./views/LandingPage', () => ({ default: () => <h1>Landing pública</h1> }))
vi.mock('./views/DashboardView', () => ({ DashboardView: () => <h1>Panel admin</h1> }))
vi.mock('./views/ResidentDashboardView', () => ({ ResidentDashboardView: () => <h1>Panel residente</h1> }))
vi.mock('./views/VehiclesView', () => ({ VehiclesView: () => <h1>Vehículos</h1> }))
vi.mock('./views/VisitsView', () => ({ VisitsView: () => <h1>Visitas</h1> }))
vi.mock('./components/RealtimeConnection', () => ({ RealtimeConnection: () => null }))
vi.mock('./components/GlobalApprovalDialogs', () => ({ GlobalApprovalDialogs: () => null }))
vi.mock('./components/NotificationBell', () => ({ NotificationBell: () => null }))
vi.mock('./components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))
vi.mock('@/components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))

function sessionUser(permissions: string[], onboardingCompletedAt: string | null | undefined) {
  const now = new Date().toISOString()
  return {
    id: '11111111-1111-4111-8111-111111111111',
    rut: null,
    name: 'Ana Rojas',
    email: 'ana@example.com',
    phone: null,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...(onboardingCompletedAt === undefined ? {} : { onboardingCompletedAt }),
    roles: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Rol',
        permissions: permissions.map((name) => ({
          id: '33333333-3333-4333-8333-333333333333',
          name,
          description: name,
          module: 'm',
          action: 'a',
        })),
      },
    ],
  }
}

function signIn(permissions: string[], onboardingCompletedAt: string | null | undefined) {
  axiosMock.api.mockImplementation(async (url: string) => {
    if (url === '/auth/user') return { data: sessionUser(permissions, onboardingCompletedAt) }
    throw httpError(404)
  })
}

function renderAt(path: string) {
  window.history.pushState({}, '', path)
  render(
    <ThemeProvider>
      <QueryClientProvider client={createTestQueryClient()}>
        <Router />
      </QueryClientProvider>
    </ThemeProvider>,
  )
}

const RESIDENT = ['visits.read', 'vehicles.read']
const DONE = '2026-12-09T10:00:00.000Z'

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  axiosMock.api.mockRejectedValue(httpError(401))
})

afterEach(() => {
  window.history.pushState({}, '', '/')
})

describe('Router: configuración guiada del residente', () => {
  it('un residente con el onboarding pendiente entra por "/" a /welcome, no a su panel', async () => {
    signIn(RESIDENT, null)
    renderAt('/')

    expect(await screen.findByRole('heading', { name: /Te damos la bienvenida, Ana/ })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/welcome')
    expect(screen.queryByRole('heading', { name: 'Panel residente' })).not.toBeInTheDocument()
  })

  it.each([
    ['/resident', 'el panel'],
    ['/vehicles', 'Vehículos'],
    ['/visits', 'Visitas'],
  ])('no se esquiva escribiendo la URL (%s: %s)', async (path) => {
    signIn(RESIDENT, null)
    renderAt(path)

    await waitFor(() => expect(window.location.pathname).toBe('/welcome'))
    expect(await screen.findByRole('heading', { name: /Te damos la bienvenida/ })).toBeInTheDocument()
  })

  it('con el onboarding completo "/welcome" redirige al panel y el panel se abre', async () => {
    signIn(RESIDENT, DONE)
    renderAt('/welcome')

    expect(await screen.findByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/resident')
  })

  it('con el onboarding completo el panel y las vistas del residente abren sin rebotar', async () => {
    signIn(RESIDENT, DONE)
    renderAt('/vehicles')

    expect(await screen.findByRole('heading', { name: 'Vehículos' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/vehicles')
  })

  it('el resto de los roles no se ve afectado aunque su onboarding figure pendiente', async () => {
    signIn(['admin.dashboard'], null)
    renderAt('/')

    expect(await screen.findByRole('heading', { name: 'Panel admin' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('un administrador que escribe /welcome va a su panel', async () => {
    signIn(['admin.dashboard'], null)
    renderAt('/welcome')

    expect(await screen.findByRole('heading', { name: 'Panel admin' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('un backend antiguo (sin el campo) no manda a nadie a /welcome', async () => {
    signIn(RESIDENT, undefined)
    renderAt('/resident')

    expect(await screen.findByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(window.location.pathname).toBe('/resident')
  })

  it('sin sesión /welcome lleva al login', async () => {
    renderAt('/welcome')

    await waitFor(() => expect(window.location.pathname).toBe('/auth/login'))
  })
})
