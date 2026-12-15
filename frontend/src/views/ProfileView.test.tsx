import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useNavigate } from 'react-router-dom'
import api from '@/lib/axios'
import { ThemeProvider } from '@/components/ThemeProvider'
import { FeedbackPanelContext } from '@/components/feedback/feedbackPanelContext'
import { CURRENT_CONSENT, makeBiometricStateWire } from '@/test/biometricsFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PROFILE_PRIVACY_PATH } from '@/helpers/privacyPolicy'
import { ProfileView } from './ProfileView'

// Sin VITE_API_URL en los tests: la instancia real de axios no se construye.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() }, authApi: { post: vi.fn() } }))

const media = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.desktop }))

const authApi = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('@/api/AuthAPI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/AuthAPI')>()),
  getUser: authApi.getUser,
}))

const authState = vi.hoisted(() => ({ user: null as unknown, logout: vi.fn() }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false, logout: authState.logout }),
}))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const ME = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ana Residente',
  rut: '11.111.111-1',
  email: 'ana@example.com',
  phone: '+56911111111',
  age: 30,
  emailVerified: true,
  status: 'active',
  isHouseholdHead: true,
  createdAt: new Date('2026-10-01T00:00:00Z'),
  updatedAt: new Date('2026-10-01T00:00:00Z'),
  deletedAt: null,
  roles: [{ id: 'role-resident', name: 'Residente', permissions: [{ name: 'biometrics.manage-own' }] }],
  family: { id: 'f1', name: 'Familia Rojas', unit: { id: 'u1', identifier: 'Casa 22' } },
}

/** Residente que ya aceptó una versión anterior de la política: la compuerta lo restringe a sus derechos. */
const PENDING_POLICY = { onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' }

function HistoryButtons() {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>
        historial atrás
      </button>
      <button type="button" onClick={() => navigate(1)}>
        historial adelante
      </button>
    </>
  )
}

function renderProfile(route: string | string[], feedbackAvailable = false) {
  return renderWithProviders(
    <ThemeProvider>
      <FeedbackPanelContext.Provider value={{ available: feedbackAvailable, open: vi.fn() }}>
        <ProfileView />
        <HistoryButtons />
      </FeedbackPanelContext.Provider>
    </ThemeProvider>,
    { route },
  )
}

function setSession(user: unknown) {
  authApi.getUser.mockResolvedValue(user)
  authState.user = user
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.get).mockReset()
  media.desktop = true
  window.localStorage.clear()
  setSession(ME)
  authState.logout.mockResolvedValue(undefined)
})

describe('ProfileView en escritorio: identidad y secciones', () => {
  it('muestra la identidad arriba del menú y las cinco secciones (sin rostro si no está disponible)', async () => {
    renderProfile('/my-profile')

    expect(await screen.findByRole('heading', { level: 1, name: 'Ana Residente' })).toBeInTheDocument()
    expect(screen.getByText('Residente')).toBeInTheDocument()
    expect(screen.getByText(/·\s*Titular/)).toBeInTheDocument()
    expect(screen.getByText('Casa 22, Familia Rojas')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Secciones de Mi perfil' })
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Tus datos', 'Seguridad', 'Avisos', 'Privacidad y mis datos'])
  })

  it('sin hash abre "Tus datos"', async () => {
    renderProfile('/my-profile')

    expect(await screen.findByRole('heading', { level: 2, name: 'Tus datos' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Tus datos' })).toHaveAttribute('aria-current', 'page')
  })

  it('el enlace de la política (/my-profile#privacidad) abre directo la sección', async () => {
    renderProfile(PROFILE_PRIVACY_PATH)

    expect(await screen.findByRole('heading', { name: 'Privacidad y mis datos', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Descargar mis datos/ })).toBeInTheDocument()
  })

  it('elegir una sección cambia el hash y "atrás" y "adelante" cambian de sección', async () => {
    const user = userEvent.setup()
    renderProfile('/my-profile')
    await screen.findByRole('heading', { level: 2, name: 'Tus datos' })

    await user.click(screen.getByRole('link', { name: 'Seguridad' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Seguridad' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Seguridad' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Seguridad' })).toHaveAttribute('href', '/my-profile#seguridad')

    await user.click(screen.getByRole('link', { name: 'Avisos' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Avisos' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'historial atrás' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Seguridad' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'historial adelante' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Avisos' })).toBeInTheDocument()
  })

  it('un hash desconocido cae en "Tus datos"', async () => {
    renderProfile('/my-profile#otra-cosa')

    expect(await screen.findByRole('heading', { level: 2, name: 'Tus datos' })).toBeInTheDocument()
  })

  it('si el perfil no carga ofrece reintentar', async () => {
    authApi.getUser.mockRejectedValueOnce(new Error('boom'))
    const user = userEvent.setup()
    renderProfile('/my-profile')

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar tu perfil')
    authApi.getUser.mockResolvedValue(ME)
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Ana Residente' })).toBeInTheDocument()
  })
})

describe('ProfileView: residente que aún no acepta la política (modo restringido)', () => {
  const offer = () => vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire() })

  it('solo muestra "Privacidad y mis datos" y "Reconocimiento en el acceso", con un aviso para volver a la política', async () => {
    offer()
    setSession({ ...ME, ...PENDING_POLICY })
    renderProfile('/my-profile')

    expect(await screen.findByRole('heading', { name: 'Privacidad y mis datos', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Privacidad y mis datos' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Reconocimiento en el acceso' })).toBeInTheDocument()
    for (const hidden of ['Tus datos', 'Seguridad', 'Avisos']) {
      expect(screen.queryByRole('link', { name: hidden })).not.toBeInTheDocument()
    }
    expect(screen.getByText('Para usar el resto de Vigilia, acepta la política de privacidad.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver a la política' })).toHaveAttribute('href', '/policy-update')
  })

  it('un enlace a otra sección cae en "Privacidad y mis datos"', async () => {
    offer()
    setSession({ ...ME, ...PENDING_POLICY })
    renderProfile('/my-profile#seguridad')

    expect(await screen.findByRole('heading', { name: 'Privacidad y mis datos', level: 2 })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Seguridad' })).not.toBeInTheDocument()
  })

  it('el personal, o quien ya aceptó la política, ve todas las secciones y ningún aviso', async () => {
    offer()
    renderProfile('/my-profile')

    expect(await screen.findByRole('link', { name: 'Seguridad' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Volver a la política' })).not.toBeInTheDocument()
  })
})

describe('ProfileView: "Reconocimiento en el acceso"', () => {
  const offer = (overrides: Record<string, unknown> = {}) => vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire(overrides) })

  it('con la función ofrecida aparece en el menú y /my-profile#reconocimiento la abre directo', async () => {
    offer()
    renderProfile('/my-profile#reconocimiento')

    expect(await screen.findByRole('heading', { name: 'Reconocimiento en el acceso' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Configurar' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Reconocimiento en el acceso' })).toHaveAttribute('href', '/my-profile#reconocimiento')
  })

  it('sin la función ni autorización previa no hay sección, y el enlace directo lo dice', async () => {
    offer({ enabled: false })
    renderProfile('/my-profile#reconocimiento')

    await screen.findByRole('heading', { level: 1, name: 'Ana Residente' })
    await vi.waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalled())
    await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
    expect(await screen.findByText(/El registro de tu rostro no está disponible para tu cuenta por ahora/)).toBeInTheDocument()
  })

  it('si el estado falla, el enlace directo también lo avisa en vez de mostrar otra sección', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('boom'))
    renderProfile('/my-profile#reconocimiento')

    expect(await screen.findByText(/El registro de tu rostro no está disponible para tu cuenta por ahora/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Tus datos' })).not.toBeInTheDocument()
  })

  it('sin el permiso biometrics.manage-own no consulta el estado del rostro', async () => {
    setSession({ ...ME, roles: [] })
    renderProfile('/my-profile')

    await screen.findByRole('heading', { level: 1, name: 'Ana Residente' })
    expect(vi.mocked(api.get).mock.calls.some(([url]) => String(url).includes('/biometrics'))).toBe(false)
  })

  it('al entrar por /my-profile#reconocimiento trae la sección a la vista y lleva el foco a su título', async () => {
    offer()
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    renderProfile('/my-profile#reconocimiento')

    const title = await screen.findByRole('heading', { name: 'Reconocimiento en el acceso' })
    await vi.waitFor(() => expect(title).toHaveFocus())
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  })

  it('con la función apagada pero con una autorización previa la sección sigue, para poder revocar', async () => {
    offer({ enabled: false, consent: { ...CURRENT_CONSENT } })
    renderProfile('/my-profile#reconocimiento')

    expect(await screen.findByRole('button', { name: 'Revocar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Configurar' })).not.toBeInTheDocument()
  })
})

describe('ProfileView en celular', () => {
  beforeEach(() => {
    media.desktop = false
  })

  it('el inicio es una tarjeta de identidad y la lista de secciones, con tema, política y cerrar sesión al final', async () => {
    renderProfile('/my-profile')

    expect(await screen.findByRole('heading', { level: 1, name: 'Ana Residente' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Tus datos' })).not.toBeInTheDocument()
    for (const name of ['Tus datos', 'Seguridad', 'Avisos', 'Privacidad y mis datos']) {
      expect(screen.getByRole('link', { name: new RegExp(name) })).toBeInTheDocument()
    }
    expect(screen.getByRole('radiogroup', { name: 'Tema' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Política de privacidad' })).toHaveAttribute('href', '/privacy-policy')
    expect(screen.getByRole('link', { name: 'Términos' })).toHaveAttribute('href', '/legal/terminos')
    expect(screen.getByRole('link', { name: 'Documentos legales' })).toHaveAttribute('href', '/legal')
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Enviar comentarios' })).not.toBeInTheDocument()
  })

  it('"Enviar comentarios" aparece solo si el servicio está disponible', async () => {
    renderProfile('/my-profile', true)

    expect(await screen.findByRole('button', { name: 'Enviar comentarios' })).toBeInTheDocument()
  })

  it('una sección abre como subpantalla con "‹ Mi perfil" que vuelve a la lista', async () => {
    const user = userEvent.setup()
    renderProfile('/my-profile')

    await user.click(await screen.findByRole('link', { name: /Seguridad/ }))
    expect(screen.getByRole('heading', { level: 2, name: 'Seguridad' })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Tema' })).not.toBeInTheDocument()
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Seguridad' })).toHaveFocus())

    await user.click(screen.getByRole('button', { name: 'Mi perfil' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana Residente' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Seguridad' })).not.toBeInTheDocument()
  })

  it('un enlace con hash abre directo la subpantalla y "‹ Mi perfil" lleva a la lista', async () => {
    const user = userEvent.setup()
    renderProfile('/my-profile#seguridad')

    expect(await screen.findByRole('heading', { level: 2, name: 'Seguridad' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mi perfil' }))
    expect(await screen.findByRole('link', { name: /Avisos/ })).toBeInTheDocument()
  })

  it('cerrar sesión desde la lista cierra la sesión', async () => {
    const user = userEvent.setup()
    renderProfile('/my-profile')

    await user.click(await screen.findByRole('button', { name: 'Cerrar sesión' }))

    await vi.waitFor(() => expect(authState.logout).toHaveBeenCalledTimes(1))
  })

  it('restringido: solo dos filas y el aviso para volver a la política', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire() })
    setSession({ ...ME, ...PENDING_POLICY })
    renderProfile('/my-profile')

    expect(await screen.findByRole('link', { name: /Privacidad y mis datos/ })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: /Reconocimiento en el acceso/ })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Seguridad/ })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver a la política' })).toBeInTheDocument()
  })
})
