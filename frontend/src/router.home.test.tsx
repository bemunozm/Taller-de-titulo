import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import userEvent from '@testing-library/user-event'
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

// Paneles y piezas globales con efectos propios (sockets, polling): aquí solo importa a dónde se llega.
vi.mock('./views/DashboardView', () => ({ DashboardView: () => <h1>Panel admin</h1> }))
vi.mock('./views/ResidentDashboardView', () => ({ ResidentDashboardView: () => <h1>Panel residente</h1> }))
vi.mock('./views/CamerasView', () => ({ default: () => <h1>Cámaras</h1> }))
vi.mock('./components/RealtimeConnection', () => ({ RealtimeConnection: () => null }))
vi.mock('./components/GlobalApprovalDialogs', () => ({ GlobalApprovalDialogs: () => null }))
vi.mock('./components/NotificationBell', () => ({ NotificationBell: () => null }))
vi.mock('./components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))
vi.mock('@/components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))

function sessionUser(permissions: string[], withFamily = false) {
  const now = new Date().toISOString()
  return {
    ...(withFamily ? { family: { id: '44444444-4444-4444-8444-444444444444', name: 'Casa 22', createdAt: now, updatedAt: now, active: true } } : {}),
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

function signIn(...permissions: string[]) {
  signInWith(permissions, false)
}

function signInWith(permissions: string[], withFamily: boolean) {
  axiosMock.api.mockImplementation(async (url: string) => {
    if (url === '/auth/user') return { data: sessionUser(permissions, withFamily) }
    throw httpError(404)
  })
}

function renderAt(path: string) {
  window.history.pushState({}, '', path)
  const queryClient = createTestQueryClient()
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <Router />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return { queryClient }
}

beforeEach(() => {
  vi.clearAllMocks()
  axiosMock.api.mockRejectedValue(httpError(401))
})

afterEach(() => {
  window.history.pushState({}, '', '/')
})

describe('Router: Inicio / logo / raíz llevan al panel del usuario', () => {
  it('con sesión de Administrador, "/" redirige a /dashboard sin pintar el login ni otra pantalla', async () => {
    signIn('admin.dashboard')
    renderAt('/')

    // Nunca pasa por el login mientras se resuelve la sesión.
    expect(await screen.findByRole('heading', { name: 'Panel admin' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('con sesión de Residente (sin ningún permiso de panel), "/" redirige a /resident y se queda ahí (sin bucle)', async () => {
    signIn('visits.read')
    renderAt('/')

    expect(await screen.findByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(window.location.pathname).toBe('/resident')
    expect(screen.getByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
  })

  it('con sesión de Residente del seed (permisos de cámaras, sin vista de todo), "/" redirige a /resident, con o sin familia', async () => {
    signInWith(['cameras.read', 'cameras.view-stream', 'streams.read', 'visits.read', 'vehicles.read'], false)
    renderAt('/')

    expect(await screen.findByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/resident')
  })

  it('con sesión de Conserje, "/" redirige a /cameras', async () => {
    signIn('condominium.view-all', 'cameras.read', 'visits.read')
    renderAt('/')

    expect(await screen.findByRole('heading', { name: 'Cámaras' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/cameras')
  })

  it('sin sesión (401), "/" redirige al login y se ve el formulario', async () => {
    renderAt('/')

    expect(await screen.findByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/auth/login')
  })

  it('sin red, "/" no manda al login: ofrece reintentar y, al volver la conexión, entra al Inicio', async () => {
    const user = userEvent.setup()
    let online = false
    axiosMock.api.mockImplementation(async (url: string) => {
      if (url !== '/auth/user') throw httpError(404)
      if (!online) throw new Error('Network Error')
      return { data: sessionUser(['admin.dashboard']) }
    })
    renderAt('/')

    expect(await screen.findByText('No pudimos conectar con Vigilia.', undefined, { timeout: 4_000 })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
    expect(screen.queryByRole('heading', { name: 'Iniciar sesión' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ir a iniciar sesión' })).toHaveAttribute('href', '/auth/login')

    online = true
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('heading', { name: 'Panel admin' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('con un error 500, "/" tampoco manda al login', async () => {
    axiosMock.api.mockRejectedValue(httpError(500))
    renderAt('/')

    expect(await screen.findByText('No pudimos conectar con Vigilia.', undefined, { timeout: 4_000 })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
  })

  it('"/login" (enlaces y marcadores antiguos) redirige a /auth/login', async () => {
    renderAt('/login')

    expect(await screen.findByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/auth/login')
  })

  it('"/auth/login" con sesión va al Inicio y se queda ahí (sin bucle)', async () => {
    signIn('admin.dashboard')
    renderAt('/auth/login')

    expect(await screen.findByRole('heading', { name: 'Panel admin' })).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(window.location.pathname).toBe('/dashboard')
  })

  it('la página 404 ofrece "Ir al inicio", que apunta a "/"', async () => {
    renderAt('/ruta-que-no-existe')

    expect(await screen.findByRole('link', { name: 'Ir al inicio' })).toHaveAttribute('href', '/')
  })

  it('"Inicio" y el logo del layout apuntan al panel del usuario, no a "/"', async () => {
    signIn('admin.dashboard')
    renderAt('/resident')

    await screen.findByRole('heading', { name: 'Panel residente' })
    await waitFor(() => {
      const links = screen.getAllByRole('link', { name: 'Inicio' })
      expect(links.length).toBeGreaterThan(0)
      for (const link of links) expect(link).toHaveAttribute('href', '/dashboard')
    })
    for (const logo of screen.getAllByRole('link', { name: /VigilIA\+/ })) {
      expect(logo).toHaveAttribute('href', '/dashboard')
    }
    expect(document.querySelector('a[href="/"]')).toBeNull()
  })

  it('el Residente del seed ve "Inicio" (a /resident) y "Cámaras" como entradas separadas del menú', async () => {
    signInWith(['cameras.read', 'cameras.view-stream', 'streams.read', 'visits.read', 'vehicles.read'], true)
    renderAt('/my-profile')

    await waitFor(() => {
      for (const link of screen.getAllByRole('link', { name: 'Inicio' })) {
        expect(link).toHaveAttribute('href', '/resident')
      }
      expect(screen.getAllByRole('link', { name: 'Cámaras' }).length).toBeGreaterThan(0)
      for (const link of screen.getAllByRole('link', { name: 'Cámaras' })) {
        expect(link).toHaveAttribute('href', '/cameras')
      }
    })
  })

  it('"Inicio" de un Residente apunta a /resident', async () => {
    signIn('visits.read')
    renderAt('/my-profile')

    await waitFor(() => {
      for (const link of screen.getAllByRole('link', { name: 'Inicio' })) {
        expect(link).toHaveAttribute('href', '/resident')
      }
    })
  })
})

describe('Router: shell y rutas nuevas', () => {
  it('/more abre el menú Más para cualquier persona con sesión', async () => {
    signIn('visits.read')
    renderAt('/more')

    expect(await screen.findByRole('region', { name: 'Cuenta' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument()
  })

  it('las rutas antiguas /conserje y /residente redirigen a /cameras (protegida)', async () => {
    signIn('cameras.read')
    renderAt('/conserje')

    expect(await screen.findByRole('heading', { name: 'Cámaras' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/cameras')
  })

  it('/settings/cameras exige cameras.update: con solo cameras.read (Residente) termina en 403', async () => {
    signIn('cameras.read', 'access.manual-open')
    renderAt('/settings/cameras')

    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })

  it('/settings entra por permisos de administración: Administrador y Desarrollador (sin rol Administrador) abren la portada', async () => {
    signIn('users.update', 'roles.read')
    renderAt('/settings')

    expect(await screen.findByRole('heading', { level: 1, name: 'Configuración' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings')
  })

  it('/settings con solo admin.dashboard (Desarrollador) también entra', async () => {
    signIn('admin.dashboard')
    renderAt('/settings')

    expect(await screen.findByRole('heading', { level: 1, name: 'Configuración' })).toBeInTheDocument()
  })

  it('/settings no se abre a Conserje, Seguridad ni Residente: sus permisos de lectura no bastan', async () => {
    signIn('cameras.read', 'cameras.view-stream', 'families.read', 'units.read', 'detections.read', 'users.read', 'visits.read')
    renderAt('/settings')

    await waitFor(() => expect(window.location.pathname).toBe('/403'))
  })

  it('/residente sin permiso de cámaras termina en 403, ya no muestra las cámaras', async () => {
    signIn('visits.read')
    renderAt('/residente')

    await waitFor(() => expect(window.location.pathname).toBe('/403'))
    expect(screen.queryByRole('heading', { name: 'Cámaras' })).not.toBeInTheDocument()
  })
})
