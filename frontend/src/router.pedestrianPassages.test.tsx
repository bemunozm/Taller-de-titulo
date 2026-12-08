import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { ThemeProvider } from '@/components/ThemeProvider'
import Router from './router'

// Mismo permiso y roles que el detalle de anomalía (y que la lista de Trazabilidad):
// `detections.read` + Administrador / Super Administrador / Conserje.

const ID = '11111111-1111-4111-8111-111111111111'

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
    if (url.startsWith('/pedestrian-passages/')) {
      return {
        data: {
          id: '11111111-1111-4111-8111-111111111111',
          cameraId: 'cam-uuid',
          cameraName: 'Acceso HD',
          direction: 'entry',
          crossedAt: '2026-12-04T23:40:00.000Z',
          hasSnapshot: false,
        },
      }
    }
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

const PEOPLE_DETAIL = `/traceability/people/${ID}`
const ANOMALY_DETAIL = `/traceability/anomalies/${ID}`

describe('Router: detalle del registro de personas (permisos)', () => {
  it('con detections.read y rol de conserjería se ve el detalle', async () => {
    renderAt(PEOPLE_DETAIL, { roleName: 'Conserje', permissions: ['detections.read'] })

    // La ruta antigua abre Trazabilidad con la pestaña Personas y ese paso en el panel de detalle.
    expect(await screen.findByRole('heading', { level: 2, name: 'Entró' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Trazabilidad' })).toBeInTheDocument()
    expect(window.location.pathname).toBe(PEOPLE_DETAIL)
  })

  it('sin detections.read redirige a 403, igual que el detalle de anomalías', async () => {
    renderAt(PEOPLE_DETAIL, { roleName: 'Conserje', permissions: ['visits.read'] })
    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })

  it('un rol sin acceso a Trazabilidad (residente) tampoco entra, aunque tenga el permiso', async () => {
    renderAt(PEOPLE_DETAIL, { roleName: 'Residente', permissions: ['detections.read'] })
    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })

  it('la visibilidad es idéntica a la del detalle de anomalías', async () => {
    renderAt(ANOMALY_DETAIL, { roleName: 'Conserje', permissions: ['visits.read'] })
    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })
})
