import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@/components/ThemeProvider'
import { createTestQueryClient } from '@/test/renderWithProviders'
import Router from './router'

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: { message: 'x' } }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const axiosMock = vi.hoisted(() => {
  const api = vi.fn()
  const get = vi.fn()
  return { api, get, authApi: { get: vi.fn(), post: vi.fn() } }
})
vi.mock('@/lib/axios', () => ({
  default: Object.assign(axiosMock.api, { get: axiosMock.get, post: vi.fn(), request: vi.fn() }),
  authApi: axiosMock.authApi,
}))

vi.mock('./views/LandingPage', () => ({ default: () => <h1>Landing pública</h1> }))
vi.mock('./components/RealtimeConnection', () => ({ RealtimeConnection: () => null }))
vi.mock('./components/GlobalApprovalDialogs', () => ({ GlobalApprovalDialogs: () => null }))
vi.mock('./components/NotificationBell', () => ({ NotificationBell: () => null }))
vi.mock('./components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))
vi.mock('@/components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))

function sessionUser(roleName: string, ...permissions: string[]) {
  const now = new Date().toISOString()
  return {
    id: '11111111-1111-4111-8111-111111111111',
    rut: null,
    name: 'Ana',
    email: 'ana@example.com',
    phone: null,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    roles: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: roleName,
        permissions: permissions.map((name) => ({ id: '33333333-3333-4333-8333-333333333333', name, description: name, module: 'm', action: 'a' })),
      },
    ],
  }
}

function signIn(roleName: string, ...permissions: string[]) {
  axiosMock.api.mockImplementation(async (url: string) => {
    if (url === '/auth/user') return { data: sessionUser(roleName, ...permissions) }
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

beforeEach(() => {
  vi.clearAllMocks()
  axiosMock.api.mockRejectedValue(httpError(401))
  axiosMock.get.mockImplementation(async (url: string) => {
    if (url === '/roles') return { data: [] }
    throw httpError(404)
  })
})

afterEach(() => {
  window.history.pushState({}, '', '/')
})

describe('Router: roles es una sola vista con el estado en la URL', () => {
  it('/settings/roles abre la vista con roles.read', async () => {
    signIn('Administrador', 'roles.read', 'users.update')
    renderAt('/settings/roles')
    expect(await screen.findByRole('heading', { level: 1, name: 'Roles y permisos' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings/roles')
  })

  it('sin roles.read termina en 403', async () => {
    signIn('Residente', 'visits.read')
    renderAt('/settings/roles')
    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })

  it('/roles redirige a /settings/roles conservando la URL', async () => {
    signIn('Administrador', 'roles.read', 'users.update')
    renderAt('/roles?q=conserje')
    expect(await screen.findByRole('heading', { level: 1, name: 'Roles y permisos' })).toBeInTheDocument()
    expect(window.location.pathname + window.location.search).toBe('/settings/roles?q=conserje')
  })

  it.each(['/roles/create', '/settings/roles/create'])('%s abre el formulario de nuevo rol del super administrador', async (path) => {
    signIn('Super Administrador', 'roles.read', 'roles.create')
    renderAt(path)
    expect(await screen.findByRole('dialog', { name: 'Nuevo rol' })).toBeInTheDocument()
    expect(window.location.pathname + window.location.search).toBe('/settings/roles?new=1')
  })

  it.each(['/roles/edit/a0000000-0000-4000-8000-000000000004', '/settings/roles/edit/a0000000-0000-4000-8000-000000000004'])(
    '%s lleva a /settings/roles con ?edit=<id>',
    async (path) => {
      signIn('Administrador', 'roles.read', 'users.update')
      renderAt(path)
      expect(await screen.findByRole('heading', { level: 1, name: 'Roles y permisos' })).toBeInTheDocument()
      // Quien no es super administrador no abre el formulario: el parámetro se limpia.
      await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/settings/roles'))
    },
  )
})
