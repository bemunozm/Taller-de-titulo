import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { ThemeProvider } from '@/components/ThemeProvider'
import Router from './router'

// La bandeja de avisos, las preferencias y los equipos solo piden sesión: un rol personalizado, sin
// ningún permiso `notifications.*`, tiene campana y página de avisos. Solo la prueba de avisos exige
// `notifications.create`.

interface TestUser {
  roleName: string
  permissions: string[]
}

const session = vi.hoisted(() => ({ user: null as null | { roleName: string; permissions: string[] } }))

const axiosMock = vi.hoisted(() => {
  const respond = async (url: string) => {
    if (url === '/auth/user' && session.user) {
      const stamp = '2026-12-04T12:00:00.000Z'
      return {
        data: {
          id: '22222222-2222-4222-8222-222222222222',
          rut: null,
          name: 'Persona de prueba',
          email: 'prueba@example.cl',
          phone: null,
          emailVerified: true,
          createdAt: stamp,
          updatedAt: stamp,
          deletedAt: null,
          roles: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              name: session.user.roleName,
              permissions: session.user.permissions.map((name, index) => ({
                id: `44444444-4444-4444-8444-44444444444${index}`,
                name,
                description: name,
                module: name.split('.')[0],
                action: name.split('.')[1] ?? '',
              })),
            },
          ],
        },
      }
    }
    if (url === '/notifications') {
      return { data: { notifications: [], total: 0, unreadCount: 0, pendingResponseCount: 0, nextCursor: null, hasMore: false } }
    }
    if (url === '/notifications/summary') return { data: { unread: 0, pendingResponses: 0 } }
    if (url === '/notifications/preferences') {
      return { data: { topics: [], events: [], doNotDisturb: { enabled: false, from: '22:00', to: '07:00', allowUrgent: true } } }
    }
    if (url === '/notifications/push/config') return { data: { enabled: false, publicKey: null } }
    throw new Error('sin respuesta en el test')
  }
  const api = Object.assign(vi.fn(respond), { get: vi.fn(respond), post: vi.fn(respond), request: vi.fn(respond) })
  const authApi = { get: vi.fn(respond), post: vi.fn(respond) }
  return { api, authApi }
})
vi.mock('@/lib/axios', () => ({ default: axiosMock.api, authApi: axiosMock.authApi }))

function renderAt(path: string, user: TestUser) {
  session.user = user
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
})

afterEach(() => {
  session.user = null
  window.history.pushState({}, '', '/')
})

const NO_PERMISSIONS: TestUser = { roleName: 'Rol personalizado', permissions: [] }

describe('Router: avisos sin permisos notifications.*', () => {
  it('un rol sin ningún permiso de avisos entra a /notifications', async () => {
    renderAt('/notifications', NO_PERMISSIONS)
    expect(await screen.findByRole('heading', { level: 1, name: 'Avisos' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/notifications')
  })

  it('y a "Qué me avisan"', async () => {
    renderAt('/profile/notifications', NO_PERMISSIONS)
    await waitFor(() => expect(window.location.pathname).toBe('/profile/notifications'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Qué me avisan' })).toBeInTheDocument()
  })

  it('la prueba de avisos sigue pidiendo notifications.create', async () => {
    renderAt('/notifications-test', NO_PERMISSIONS)
    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })

  it('con notifications.create entra a la prueba de avisos y ve la conexión en vivo', async () => {
    renderAt('/notifications-test', { roleName: 'Administrador', permissions: ['notifications.create'] })
    expect(await screen.findByRole('heading', { level: 1, name: 'Probar avisos' })).toBeInTheDocument()
    expect(screen.getByText(/Sin conexión en vivo|Conectado/)).toBeInTheDocument()
  })
})
