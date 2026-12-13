import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@/components/ThemeProvider'
import { userSchema } from '@/types/index'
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

vi.mock('./views/ResidentDashboardView', () => ({ ResidentDashboardView: () => <h1>Panel residente</h1> }))
vi.mock('@/components/onboarding/OnboardingWizard', () => ({ OnboardingWizard: () => <h1>Asistente de bienvenida</h1> }))
vi.mock('./components/RealtimeConnection', () => ({ RealtimeConnection: () => null }))
vi.mock('./components/GlobalApprovalDialogs', () => ({ GlobalApprovalDialogs: () => null }))
vi.mock('./components/NotificationBell', () => ({ NotificationBell: () => null }))
vi.mock('./components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))
vi.mock('@/components/GlobalSecurityNotifications', () => ({ GlobalSecurityNotifications: () => null }))

function sessionPayload(extra: Record<string, unknown>) {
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
        name: 'Residente',
        permissions: [{ id: '33333333-3333-4333-8333-333333333333', name: 'visits.read', description: 'x', module: 'm', action: 'a' }],
      },
    ],
    ...extra,
  }
}

interface Screen {
  name: string
  path: string
  /** Campos extra de la sesión para que la ruta muestre su pantalla en vez de redirigir. */
  extra: Record<string, unknown>
  /** Algo que solo se ve cuando la pantalla de la ruta está en pantalla. */
  visible: () => HTMLElement
}

const SCREENS: Screen[] = [
  { name: 'StackedLayout (/resident)', path: '/resident', extra: {}, visible: () => screen.getByRole('heading', { name: 'Panel residente' }) },
  {
    name: 'WelcomeView (/welcome)',
    path: '/welcome',
    extra: { onboardingCompletedAt: null },
    visible: () => screen.getByRole('heading', { name: 'Asistente de bienvenida' }),
  },
  {
    name: 'PolicyUpdateView (/policy-update)',
    path: '/policy-update',
    extra: { onboardingCompletedAt: '2026-12-01T10:00:00.000Z', privacyPolicyAcceptedVersion: null, currentPrivacyPolicyVersion: '5.0' },
    visible: () => screen.getByRole('heading', { name: 'Antes de seguir, revisa la política de privacidad' }),
  },
]

type UserReply = { kind: 'user' } | { kind: 'status'; status: number } | { kind: 'network' }

function replyWith(getReply: () => UserReply, extra: Record<string, unknown>) {
  axiosMock.api.mockImplementation(async (url: string) => {
    if (url !== '/auth/user') throw httpError(404)
    const reply = getReply()
    if (reply.kind === 'network') throw new Error('Network Error')
    if (reply.kind === 'status') throw httpError(reply.status)
    return { data: sessionPayload(extra) }
  })
}

function renderAt(path: string, cachedUserExtra?: Record<string, unknown>) {
  window.history.pushState({}, '', path)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  // Una sesión que ya estaba en caché (la persona venía usando la app): la consulta se relee al montar.
  if (cachedUserExtra) queryClient.setQueryData(['user'], userSchema.parse(sessionPayload(cachedUserExtra)))
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <Router />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return { queryClient }
}

async function settle(ms = 80) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  window.history.pushState({}, '', '/')
})

describe.each(SCREENS)('$name: un error de red no manda al login', ({ path, extra, visible }) => {
  it('si el servidor rechaza la sesión (401) va al login', async () => {
    replyWith(() => ({ kind: 'status', status: 401 }), extra)
    renderAt(path)

    expect(await screen.findByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/auth/login')
  })

  it('sin red y sin usuario en caché ofrece reintentar; al volver la conexión entra', async () => {
    const user = userEvent.setup()
    let online = false
    replyWith(() => (online ? { kind: 'user' } : { kind: 'network' }), extra)
    renderAt(path)

    expect(await screen.findByText('No pudimos conectar con Vigilia.', undefined, { timeout: 4_000 })).toBeInTheDocument()
    expect(window.location.pathname).toBe(path)
    expect(screen.queryByRole('heading', { name: 'Iniciar sesión' })).not.toBeInTheDocument()

    online = true
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(visible()).toBeInTheDocument())
    expect(window.location.pathname).toBe(path)
  })

  it('un 500 sin usuario en caché tampoco manda al login', async () => {
    replyWith(() => ({ kind: 'status', status: 500 }), extra)
    renderAt(path)

    expect(await screen.findByText('No pudimos conectar con Vigilia.', undefined, { timeout: 4_000 })).toBeInTheDocument()
    expect(window.location.pathname).toBe(path)
  })

  it('con el usuario en caché y la relectura fallando por red, la pantalla sigue visible', async () => {
    replyWith(() => ({ kind: 'network' }), extra)
    const { queryClient } = renderAt(path, extra)

    expect(visible()).toBeInTheDocument()
    await waitFor(() => expect(queryClient.getQueryState(['user'])?.status).toBe('error'), { timeout: 4_000 })
    await settle()

    expect(visible()).toBeInTheDocument()
    expect(window.location.pathname).toBe(path)
    expect(screen.queryByText('No pudimos conectar con Vigilia.')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Iniciar sesión' })).not.toBeInTheDocument()
  })

  it('con el usuario en caché y un 401 en la relectura va al login y se queda ahí (sin bucle)', async () => {
    replyWith(() => ({ kind: 'status', status: 401 }), extra)
    renderAt(path, extra)

    expect(await screen.findByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
    await settle()
    expect(window.location.pathname).toBe('/auth/login')
    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
  })
})

describe('Login con la sesión sin confirmar', () => {
  it('con usuario en caché y un error de red, "/auth/login" lleva a su Inicio y se queda ahí (sin bucle)', async () => {
    replyWith(() => ({ kind: 'network' }), {})
    const { queryClient } = renderAt('/auth/login', {})

    await waitFor(() => expect(queryClient.getQueryState(['user'])?.status).toBe('error'), { timeout: 4_000 })
    await settle()

    // La sesión no fue rechazada: no hay motivo para mostrar el login ni para volver a él.
    expect(screen.getByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/resident')
  })

  it('con usuario en caché y un 401, "/auth/login" muestra el formulario y no rebota (sin bucle)', async () => {
    replyWith(() => ({ kind: 'status', status: 401 }), {})
    const { queryClient } = renderAt('/auth/login', {})

    await waitFor(() => expect(queryClient.getQueryState(['user'])?.status).toBe('error'), { timeout: 4_000 })
    await settle()

    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/auth/login')
  })
})
