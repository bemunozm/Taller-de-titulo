import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import api from '@/lib/axios'
import { CURRENT_CONSENT, makeBiometricStateWire } from '@/test/biometricsFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PROFILE_PRIVACY_PATH } from '@/helpers/privacyPolicy'
import ProfileView from './ProfileView'

// Sin VITE_API_URL en los tests: la instancia real de axios no se construye.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() }, authApi: { post: vi.fn() } }))

const authApi = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('@/api/AuthAPI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/AuthAPI')>()),
  getUser: authApi.getUser,
}))

const ME = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ana Residente',
  rut: '11.111.111-1',
  email: 'ana@example.com',
  phone: '+56911111111',
  age: 30,
  emailVerified: true,
  createdAt: new Date('2026-10-01T00:00:00Z'),
  updatedAt: new Date('2026-10-01T00:00:00Z'),
  deletedAt: null,
  roles: [{ id: 'role-resident', name: 'Residente', permissions: [{ name: 'biometrics.manage-own' }] }],
  family: null,
}

/** Residente que ya aceptó una versión anterior de la política: la compuerta lo restringe a sus derechos. */
const PENDING_POLICY = { onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockReset()
  authApi.getUser.mockResolvedValue(ME)
})

describe('ProfileView: "Privacidad y mis datos"', () => {
  it('el enlace de la política (/my-profile#privacidad) abre directo la sección', async () => {
    renderWithProviders(<ProfileView />, { route: PROFILE_PRIVACY_PATH })

    expect(await screen.findByRole('heading', { name: 'Privacidad y mis datos' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Descargar mis datos' })).toBeInTheDocument()
  })

  it('sin hash abre "Información Personal" y la sección se elige desde el menú', async () => {
    const user = userEvent.setup()
    renderWithProviders(<ProfileView />, { route: '/my-profile' })

    await screen.findByText('Ana Residente', { selector: 'h1' })
    expect(screen.queryByRole('heading', { name: 'Privacidad y mis datos' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Privacidad y mis datos/ }))
    expect(screen.getByRole('heading', { name: 'Privacidad y mis datos' })).toBeInTheDocument()
  })
})

describe('ProfileView: residente que aún no acepta la política (modo restringido)', () => {
  const offer = () => vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire() })

  it('solo muestra "Privacidad y mis datos" y "Reconocimiento en el acceso", con un aviso para volver a la política', async () => {
    offer()
    authApi.getUser.mockResolvedValue({ ...ME, ...PENDING_POLICY })
    renderWithProviders(<ProfileView />, { route: '/my-profile' })

    expect(await screen.findByRole('heading', { name: 'Privacidad y mis datos' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Privacidad y mis datos/ })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Reconocimiento en el acceso/ })).toBeInTheDocument()
    for (const hidden of [/Información Personal/, /Seguridad/, /Avisos/, /Información de Cuenta/]) {
      expect(screen.queryByRole('button', { name: hidden })).not.toBeInTheDocument()
    }
    expect(screen.getByText('Para usar el resto de Vigilia, acepta la política de privacidad.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver a la política' })).toHaveAttribute('href', '/policy-update')
  })

  it('el personal, o quien ya aceptó la política, ve todas las secciones y ningún aviso', async () => {
    offer()
    renderWithProviders(<ProfileView />, { route: '/my-profile' })

    expect(await screen.findByRole('button', { name: /Información Personal/ })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Volver a la política' })).not.toBeInTheDocument()
  })
})

describe('ProfileView: "Reconocimiento en el acceso"', () => {
  const offer = (overrides: Record<string, unknown> = {}) => vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire(overrides) })

  it('con la función ofrecida aparece en el menú y /my-profile#reconocimiento la abre directo', async () => {
    offer()
    renderWithProviders(<ProfileView />, { route: '/my-profile#reconocimiento' })

    expect(await screen.findByRole('heading', { name: 'Reconocimiento en el acceso' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Configurar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Reconocimiento en el acceso/ })).toBeInTheDocument()
  })

  it('sin la función ni autorización previa no hay sección, y el enlace directo cae en Información Personal', async () => {
    offer({ enabled: false })
    renderWithProviders(<ProfileView />, { route: '/my-profile#reconocimiento' })

    await screen.findByText('Ana Residente', { selector: 'h1' })
    await vi.waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalled())
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /Reconocimiento en el acceso/ })).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
    // El enlace directo no cae en silencio en otra sección: dice que no está disponible.
    expect(await screen.findByText(/El registro de tu rostro no está disponible para tu cuenta por ahora/)).toBeInTheDocument()
  })

  it('si el estado falla, el enlace directo también lo avisa en vez de mostrar otra sección', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    renderWithProviders(<ProfileView />, { route: '/my-profile#reconocimiento' })

    expect(await screen.findByText(/El registro de tu rostro no está disponible para tu cuenta por ahora/)).toBeInTheDocument()
    expect(screen.queryByText('Información Personal', { selector: 'h2' })).not.toBeInTheDocument()
  })

  it('sin el permiso biometrics.manage-own no consulta el estado del rostro', async () => {
    authApi.getUser.mockResolvedValue({ ...ME, roles: [] })
    renderWithProviders(<ProfileView />, { route: '/my-profile' })

    await screen.findByText('Ana Residente', { selector: 'h1' })
    expect(vi.mocked(api.get)).not.toHaveBeenCalledWith('/biometrics/me', expect.anything())
    expect(vi.mocked(api.get).mock.calls.some(([url]) => String(url).includes('/biometrics'))).toBe(false)
  })

  it('al entrar por /my-profile#reconocimiento trae la sección a la vista y lleva el foco a su título', async () => {
    offer()
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    renderWithProviders(<ProfileView />, { route: '/my-profile#reconocimiento' })

    const title = await screen.findByRole('heading', { name: 'Reconocimiento en el acceso' })
    await vi.waitFor(() => expect(title).toHaveFocus())
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  })

  it('con la función apagada pero con una autorización previa la sección sigue, para poder revocar', async () => {
    offer({ enabled: false, consent: { ...CURRENT_CONSENT } })
    renderWithProviders(<ProfileView />, { route: '/my-profile#reconocimiento' })

    expect(await screen.findByRole('button', { name: 'Revocar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Configurar' })).not.toBeInTheDocument()
  })
})
