import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { accessUser, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { makeSessionUser } from '@/test/onboardingFixtures'
import type { User } from '@/types/index'
import { PolicyUpdateView } from './PolicyUpdateView'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() }, authApi: { post: vi.fn() } }))

const authApi = vi.hoisted(() => ({ getUser: vi.fn(), acceptPrivacyPolicy: vi.fn() }))
vi.mock('@/api/AuthAPI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/AuthAPI')>()),
  getUser: authApi.getUser,
  acceptPrivacyPolicy: authApi.acceptPrivacyPolicy,
}))

const logoutMock = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('@/hooks/useLogout', () => ({ useLogout: () => logoutMock }))

const CURRENT = '5.0'

/** Residente que ya completó el asistente y aceptó la 4.0. */
function residentUser(overrides: Partial<User> = {}): User {
  return {
    ...makeSessionUser({
      onboardingCompletedAt: '2026-12-01T10:00:00.000Z',
      privacyPolicyAcceptedVersion: '4.0',
      privacyPolicyAcceptedAt: '2026-12-01T10:00:00.000Z',
      currentPrivacyPolicyVersion: CURRENT,
    }),
    roles: accessUser('Residente', ['visits.read']).roles as unknown as User['roles'],
    ...overrides,
  }
}

/** Lo que el servidor guarda: `getUser` lo devuelve y aceptar lo actualiza, como en producción. */
const server = vi.hoisted(() => ({ user: null as unknown }))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="where">{`${location.pathname}${location.search}`}</div>
}

function renderView(options: { from?: string } = {}) {
  // Sin `gcTime: 0`: la caché del usuario sigue ahí después de salir de la pantalla y se puede inspeccionar.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const entry = { pathname: '/policy-update', state: options.from ? { from: options.from } : undefined }
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/policy-update" element={<PolicyUpdateView />} />
          <Route path="/resident" element={<p>Inicio del residente</p>} />
          <Route path="/cameras" element={<p>Cámaras</p>} />
          <Route path="/visits" element={<p>Visitas</p>} />
          <Route path="/auth/login" element={<p>Ingreso</p>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { queryClient }
}

beforeEach(() => {
  vi.clearAllMocks()
  server.user = residentUser()
  authApi.getUser.mockImplementation(async () => server.user)
  authApi.acceptPrivacyPolicy.mockImplementation(async (version: string) => {
    server.user = { ...(server.user as User), privacyPolicyAcceptedVersion: version, privacyPolicyAcceptedAt: '2026-12-10T12:00:00.000Z' }
  })
  logoutMock.mockResolvedValue(undefined)
})

describe('PolicyUpdateView: la política cambió', () => {
  it('muestra el título, la versión, qué cambió, el enlace a la política completa y la nota del rostro', async () => {
    renderView()

    const title = await screen.findByRole('heading', { level: 1, name: 'Actualizamos la política de privacidad' })
    expect(title).toHaveFocus()
    expect(screen.getByText(`Antes de seguir, revisa lo que cambió. Versión ${PRIVACY_POLICY_VERSION}, vigente desde el ${PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}.`)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Qué cambió' })).toBeInTheDocument()
    expect(screen.getByText('Registro opcional de tu rostro')).toBeInTheDocument()
    expect(screen.getByText('Solo si tú lo autorizas y cuando tu condominio lo active.')).toBeInTheDocument()
    expect(screen.queryByText(/Ahora puedes registrar tu rostro/)).not.toBeInTheDocument()
    expect(screen.getByText('Comparación en el acceso')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Donde el condominio la active, el sistema compara el rostro de quien cruza con los rostros registrados. Solo lo ve la administración y no abre nada.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Lo demás sigue igual')).toBeInTheDocument()
    expect(screen.getByText('Aceptar la política no registra tu rostro: eso se autoriza aparte.')).toBeInTheDocument()

    const link = screen.getByRole('link', { name: /Leer la política completa/ })
    expect(link).toHaveAttribute('href', '/privacy-policy')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('el botón se habilita solo con la casilla marcada', async () => {
    const user = userEvent.setup()
    renderView()

    const button = await screen.findByRole('button', { name: 'Aceptar y continuar' })
    expect(button).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    expect(button).toBeEnabled()
    await user.click(screen.getByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    expect(button).toBeDisabled()
  })

  it('acepta la versión vigente, actualiza al usuario en la caché, NO completa el asistente y vuelve al inicio', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderView()

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    await waitFor(() => expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledWith(CURRENT))
    expect(await screen.findByText('Inicio del residente')).toBeInTheDocument()
    expect(queryClient.getQueryData<User>(['user'])?.privacyPolicyAcceptedVersion).toBe(CURRENT)
    expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledTimes(1)
  })

  it('vuelve a la ruta interna a la que iba, con su búsqueda', async () => {
    const user = userEvent.setup()
    renderView({ from: '/visits?filter=today' })

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByText('Visitas')).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('/visits?filter=today')
  })

  it('un destino externo o roto se ignora y va al inicio de la persona', async () => {
    const user = userEvent.setup()
    renderView({ from: 'https://evil.example/phish' })

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByText('Inicio del residente')).toBeInTheDocument()
  })

  it('el personal que ve todo el condominio vuelve a su panel de cámaras', async () => {
    const user = userEvent.setup()
    server.user = residentUser({ roles: accessUser('Conserje', CONCIERGE_PERMISSIONS).roles as unknown as User['roles'] })
    renderView()

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByText('Cámaras')).toBeInTheDocument()
  })

  it('si falla muestra el error en línea, deja reintentar y no navega', async () => {
    const user = userEvent.setup()
    authApi.acceptPrivacyPolicy.mockRejectedValueOnce(new ApiError('No pudimos registrar tu aceptación. Inténtalo de nuevo.', 500))
    renderView()

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByText('No pudimos registrar tu aceptación. Inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Actualizamos la política de privacidad' })).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('/policy-update')

    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))
    expect(await screen.findByText('Inicio del residente')).toBeInTheDocument()
    expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledTimes(2)
  })

  it('con la sesión vencida (401) no muestra el mensaje crudo: avisa y ofrece iniciar sesión', async () => {
    const user = userEvent.setup()
    authApi.acceptPrivacyPolicy.mockRejectedValueOnce(new ApiError('Unauthorized', 401))
    renderView()

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByText('Tu sesión terminó. Inicia sesión de nuevo para continuar.')).toBeInTheDocument()
    expect(screen.queryByText('Unauthorized')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }))
    expect(await screen.findByText('Ingreso')).toBeInTheDocument()
  })

  it('un error técnico del servidor se reemplaza por un mensaje en español', async () => {
    const user = userEvent.setup()
    authApi.acceptPrivacyPolicy.mockRejectedValueOnce(new ApiError('Internal server error', 500))
    renderView()

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByText('No pudimos registrar tu aceptación. Inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText('Internal server error')).not.toBeInTheDocument()
  })

  it('el residente puede ir a ver o descargar sus datos sin aceptar, y no ve "Ahora no"', async () => {
    renderView()

    const link = await screen.findByRole('link', { name: 'No acepto: ver o descargar mis datos' })
    expect(link).toHaveAttribute('href', '/my-profile#privacidad')
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
  })

  it('el personal ve "Ahora no" (vuelve a donde estaba sin aceptar) y no ve la salida de los datos', async () => {
    const user = userEvent.setup()
    server.user = residentUser({ roles: accessUser('Conserje', CONCIERGE_PERMISSIONS).roles as unknown as User['roles'] })
    renderView({ from: '/visits' })

    expect(screen.queryByRole('link', { name: 'No acepto: ver o descargar mis datos' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Ahora no' }))

    expect(await screen.findByText('Visitas')).toBeInTheDocument()
    expect(authApi.acceptPrivacyPolicy).not.toHaveBeenCalled()
  })

  it('mientras envía deshabilita el botón y la casilla', async () => {
    const user = userEvent.setup()
    authApi.acceptPrivacyPolicy.mockReturnValue(new Promise(() => undefined))
    renderView()

    await user.click(await screen.findByRole('checkbox', { name: 'He leído y acepto la política de privacidad' }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByRole('button', { name: 'Registrando…' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'He leído y acepto la política de privacidad' })).toBeDisabled()
  })

  it('"Cerrar sesión" usa el cierre de sesión existente y no acepta nada', async () => {
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Cerrar sesión' }))

    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(authApi.acceptPrivacyPolicy).not.toHaveBeenCalled()
  })

  it('primera aceptación: título propio y el resumen de la política, sin "Qué cambió"', async () => {
    server.user = residentUser({ privacyPolicyAcceptedVersion: null, privacyPolicyAcceptedAt: null })
    renderView()

    expect(await screen.findByRole('heading', { level: 1, name: 'Antes de seguir, revisa la política de privacidad' })).toBeInTheDocument()
    expect(screen.getByText(/Es un resumen: la política completa está disponible\. Versión 5\.0/)).toBeInTheDocument()
    for (const title of ['Qué datos usamos', 'Para qué los usamos', 'Quiénes más los procesan', 'Reconocimiento de tu rostro', 'Tus derechos']) {
      expect(screen.getByText(title)).toBeInTheDocument()
    }
    expect(screen.queryByRole('heading', { name: 'Qué cambió' })).not.toBeInTheDocument()
    expect(screen.queryByText('Aceptar la política no registra tu rostro: eso se autoriza aparte.')).not.toBeInTheDocument()
  })

  it('sin sesión va al login', async () => {
    authApi.getUser.mockRejectedValue(new ApiError('No autorizado', 401))
    renderView()

    expect(await screen.findByText('Ingreso')).toBeInTheDocument()
  })

  it('quien ya aceptó la vigente no ve la pantalla: va a donde iba', async () => {
    server.user = residentUser({ privacyPolicyAcceptedVersion: CURRENT })
    renderView({ from: '/visits' })

    expect(await screen.findByText('Visitas')).toBeInTheDocument()
  })

  it('el residente con el asistente pendiente no la ve aquí (la acepta en el paso Privacidad)', async () => {
    server.user = residentUser({ onboardingCompletedAt: null })
    renderView()

    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Actualizamos la política de privacidad' })).not.toBeInTheDocument())
  })
})
