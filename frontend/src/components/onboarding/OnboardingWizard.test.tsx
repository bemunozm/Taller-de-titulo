import { useQuery } from '@tanstack/react-query'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import api from '@/lib/axios'
import { ApiError } from '@/helpers/httpErrors'
import { loadOnboardingStep, onboardingStorageKey } from '@/helpers/onboarding'
import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { TERMS_VERSION } from '@/legal/legalVersions'
import type { PushChannel } from '@/hooks/usePushChannel'
import { makeBiometricStateWire } from '@/test/biometricsFixtures'
import { ME_ID, acceptedPrivacy, makeHousehold, makeInvitation, makeMember, makeSessionUser } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { User } from '@/types/index'
import { OnboardingWizard } from './OnboardingWizard'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() }, authApi: { post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useMediaQuery')>()),
  useIsDesktop: () => true,
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const authApi = vi.hoisted(() => ({
  updateProfile: vi.fn(),
  uploadProfilePicture: vi.fn(),
  deleteProfilePicture: vi.fn(),
  acceptPrivacyPolicy: vi.fn(),
  completeOnboarding: vi.fn(),
}))
vi.mock('@/api/AuthAPI', () => authApi)

// El paso de instalar y avisos y el resumen final leen el canal de avisos: aquí se controla desde la prueba.
const channelState = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/hooks/usePushChannel', () => ({ usePushChannel: () => channelState.current }))
vi.mock('@/hooks/usePushDeviceActions', () => ({ usePushDeviceActions: () => ({ testFeedback: null, sendTest: vi.fn() }) }))

function makeChannel(overrides: Partial<PushChannel> = {}): PushChannel {
  return {
    status: 'unavailable',
    platform: 'desktop',
    support: { status: 'supported', platform: 'desktop', standalone: false },
    permission: 'default',
    devices: [],
    thisDevice: null,
    devicesStatus: 'success',
    activation: { phase: 'idle', message: null, device: null },
    activate: vi.fn(async () => undefined),
    recheck: vi.fn(async () => undefined),
    resetActivation: vi.fn(),
    retryConfig: vi.fn(),
    ...overrides,
  }
}

const vehicleApi = vi.hoisted(() => ({ getVehicles: vi.fn() }))
vi.mock('@/api/VehicleAPI', () => vehicleApi)
const visitApi = vi.hoisted(() => ({ getVisits: vi.fn() }))
vi.mock('@/api/VisitAPI', () => visitApi)
const familyApi = vi.hoisted(() => ({
  getMyFamily: vi.fn(),
  inviteFamilyMember: vi.fn(),
  resendFamilyMemberActivation: vi.fn(),
  cancelHouseholdInvitation: vi.fn(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)

// Los formularios de vehículo y visita tienen sus propias pruebas: aquí solo importa que el asistente los abra.
vi.mock('@/components/vehicles/VehicleFormSheet', () => ({
  VehicleFormSheet: ({ target }: { target: unknown }) => (target ? <div role="dialog" aria-label="Registrar vehículo" /> : null),
}))
vi.mock('@/components/visits/VisitFormSheet', () => ({
  VisitFormSheet: ({ target, onSaved }: { target: unknown; onSaved: () => void }) =>
    target ? (
      <div role="dialog" aria-label="Nueva visita">
        <button type="button" onClick={onSaved}>
          Guardar visita
        </button>
      </div>
    ) : null,
}))

/** Lo que "el servidor" responde en `GET /auth/user`: aceptar la política o terminar lo cambia, como en producción. */
let serverSession: User

/** La sesión vive en la caché como en la app. */
function Harness() {
  const { data: user } = useQuery({ queryKey: ['user'], queryFn: () => serverSession, staleTime: Infinity })
  return (
    <Routes>
      <Route path="/welcome" element={user ? <OnboardingWizard user={user} /> : null} />
      <Route path="/resident" element={<h1>Panel residente</h1>} />
    </Routes>
  )
}

function renderWizard(user: User) {
  serverSession = user
  return renderWithProviders(<Harness />, { route: '/welcome' })
}

const heading = (name: RegExp | string) => screen.findByRole('heading', { level: 1, name })

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  authApi.updateProfile.mockResolvedValue('ok')
  authApi.acceptPrivacyPolicy.mockImplementation(async ({ privacy, terms }: { privacy: string; terms: string }) => {
    const acceptedAt = new Date().toISOString()
    serverSession = {
      ...serverSession,
      privacyPolicyAcceptedVersion: privacy,
      privacyPolicyAcceptedAt: acceptedAt,
      termsAcceptedVersion: terms,
      termsAcceptedAt: acceptedAt,
    }
  })
  authApi.completeOnboarding.mockImplementation(async () => {
    serverSession = { ...serverSession, onboardingCompletedAt: new Date().toISOString() }
  })
  vehicleApi.getVehicles.mockResolvedValue([])
  visitApi.getVisits.mockResolvedValue([])
  familyApi.getMyFamily.mockResolvedValue(makeHousehold())
  channelState.current = makeChannel()
})

describe('Asistente de bienvenida', () => {
  it('abre en la bienvenida, con el progreso y sin "Atrás"', async () => {
    renderWizard(makeSessionUser())

    expect(await heading('Te damos la bienvenida, Ana')).toHaveFocus()
    expect(screen.getByRole('progressbar', { name: 'Avance de la configuración' })).toHaveAttribute('aria-valuetext', 'Paso 1 de 8: Bienvenida')
    expect(screen.queryByRole('button', { name: 'Atrás' })).not.toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Lo que podrás hacer con Vigilia' })).toBeInTheDocument()
  })

  it('Comenzar avanza, Atrás vuelve y el paso queda guardado para esta persona', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser())

    await user.click(await screen.findByRole('button', { name: 'Comenzar' }))
    expect(await heading('Confirma tus datos')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2')
    expect(loadOnboardingStep(ME_ID)).toBe('profile')

    await user.click(screen.getByRole('button', { name: 'Atrás' }))
    expect(await heading(/Te damos la bienvenida/)).toBeInTheDocument()
  })

  it('"Ahora no" salta un paso opcional; la privacidad no tiene "Ahora no"', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser())
    await user.click(await screen.findByRole('button', { name: 'Comenzar' }))

    await user.click(await screen.findByRole('button', { name: 'Ahora no' }))

    expect(await heading('Tu privacidad')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
  })

  it('guarda nombre y teléfono del paso "Tus datos" antes de seguir', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser())
    await user.click(await screen.findByRole('button', { name: 'Comenzar' }))

    await user.type(await screen.findByLabelText('Teléfono'), '9 1234 5678')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))

    await waitFor(() => expect(authApi.updateProfile).toHaveBeenCalledTimes(1))
    // TanStack pasa un segundo argumento (contexto) a mutationFn: solo importa el primero.
    expect(authApi.updateProfile.mock.calls[0]?.[0]).toEqual({ name: 'Ana Rojas', phone: '+56912345678' })
    expect(await heading('Tu privacidad')).toBeInTheDocument()
  })

  it('valida el teléfono en español y no avanza', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser())
    await user.click(await screen.findByRole('button', { name: 'Comenzar' }))

    await user.type(await screen.findByLabelText('Teléfono'), '123')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))

    expect(await screen.findByText(/Escribe un teléfono válido/)).toBeInTheDocument()
    expect(authApi.updateProfile).not.toHaveBeenCalled()
  })

  it('quien ya tiene teléfono no puede dejarlo vacío: se le dice, en vez de aparentar que se quitó', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser({ phone: '+56912345678' }))
    await user.click(await screen.findByRole('button', { name: 'Comenzar' }))

    await user.clear(await screen.findByLabelText('Teléfono'))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))

    expect(await screen.findByText(/No se puede quitar tu teléfono desde aquí/)).toBeInTheDocument()
    expect(authApi.updateProfile).not.toHaveBeenCalled()
  })

  it('quien no tiene teléfono puede seguir sin escribirlo', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser({ phone: null }))
    await user.click(await screen.findByRole('button', { name: 'Comenzar' }))

    await user.type(await screen.findByLabelText('Nombre completo'), ' Mora')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))

    await waitFor(() => expect(authApi.updateProfile).toHaveBeenCalledTimes(1))
    expect(authApi.updateProfile.mock.calls[0]?.[0]).toEqual({ name: 'Ana Rojas Mora' })
  })
})

/** Texto de la casilla de aceptación (06-avisos-y-carteles.md §F.1). */
const ACCEPT_LABEL = /^He leído la política de privacidad \(versión 6\.0\) y acepto las condiciones de uso de la aplicación\.$/

describe('Paso de privacidad (obligatorio)', () => {
  beforeEach(() => window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'privacy' })))

  it('no se puede avanzar sin aceptar: el botón está deshabilitado y no se llama al servidor', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    const advance = screen.getByRole('button', { name: 'Aceptar y continuar' })
    expect(advance).toBeDisabled()
    await user.click(advance)

    expect(authApi.acceptPrivacyPolicy).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { level: 1, name: 'Tu privacidad' })).toBeInTheDocument()
  })

  it('resume qué datos se tratan y enlaza a la política completa', async () => {
    renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    expect(screen.getByText('Qué datos usamos')).toBeInTheDocument()
    expect(screen.getByText('Para qué los usamos')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Leer la política completa/ })
    expect(link).toHaveAttribute('href', '/privacy-policy')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('la casilla enlaza la política y las condiciones de uso en pestaña nueva y avisa que el rostro se autoriza aparte', async () => {
    renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    const label = screen.getByRole('checkbox', { name: ACCEPT_LABEL }).closest('label') as HTMLElement
    const policy = within(label).getByRole('link', { name: 'política de privacidad' })
    expect(policy).toHaveAttribute('href', '/privacy-policy')
    expect(policy).toHaveAttribute('target', '_blank')
    expect(policy).toHaveAttribute('rel', expect.stringContaining('noopener'))
    expect(within(label).getByRole('link', { name: 'condiciones de uso' })).toHaveAttribute('href', '/legal/terminos')
    expect(screen.getByRole('link', { name: /Leer las condiciones de uso/ })).toHaveAttribute('href', '/legal/terminos')
    expect(screen.getByText('El registro de tu rostro es opcional y se autoriza aparte, más adelante. Aceptar esta política no lo autoriza.')).toBeInTheDocument()
  })

  it('con los términos sin aceptar la privacidad no cuenta como aceptada, aunque la política sí lo esté', async () => {
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy({ termsAcceptedVersion: null, termsAcceptedAt: null }))

    await heading('Tu privacidad')
    expect(screen.getByRole('checkbox', { name: ACCEPT_LABEL })).not.toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: ACCEPT_LABEL }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))
    await waitFor(() => expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledWith({ privacy: PRIVACY_POLICY_VERSION, terms: TERMS_VERSION }))
  })

  it('al marcar la casilla registra la versión vigente y pasa a instalar y avisos', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    await user.click(screen.getByRole('checkbox', { name: ACCEPT_LABEL }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    await waitFor(() => expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledWith({ privacy: PRIVACY_POLICY_VERSION, terms: TERMS_VERSION }))
    expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
  })

  it('acepta la versión que el servidor da por vigente, no la de esta aplicación', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser({ currentPrivacyPolicyVersion: '7.0', currentTermsVersion: '2.0' }))

    await heading('Tu privacidad')
    expect(screen.getByText('Versión 7.0.')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    await waitFor(() => expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledWith({ privacy: '7.0', terms: '2.0' }))
    expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
  })

  it('si el servidor responde 400 (la política cambió) se queda en el paso, vuelve a pedir el visto bueno y lo explica', async () => {
    authApi.acceptPrivacyPolicy.mockRejectedValue(new ApiError('Esa versión de la política ya no es la vigente.', 400, null, null, false, 'LEGAL_VERSION_OUTDATED'))
    const user = userEvent.setup()
    const { queryClient } = renderWizard(makeSessionUser())
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await heading('Tu privacidad')
    await user.click(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('La política de privacidad o las condiciones de uso se actualizaron mientras las leías')
    expect(screen.getByRole('heading', { level: 1, name: 'Tu privacidad' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ })).not.toBeChecked()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['user'] })
  })

  it('un 400 que NO es de versión desactualizada se trata como error genérico, sin decir que la política cambió', async () => {
    authApi.acceptPrivacyPolicy.mockRejectedValue(new ApiError('termsVersion must match /^\\d+\\.\\d+$/', 400))
    const user = userEvent.setup()
    renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    await user.click(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByRole('alert')).not.toHaveTextContent('se actualizaron mientras las leías')
    expect(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ })).toBeChecked()
  })

  it('contra un backend sin términos solo envía la versión de la política', async () => {
    const user = userEvent.setup()
    renderWizard(makeSessionUser({ currentTermsVersion: undefined, termsAcceptedVersion: undefined }))

    await heading('Tu privacidad')
    await user.click(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    await waitFor(() => expect(authApi.acceptPrivacyPolicy).toHaveBeenCalledWith({ privacy: PRIVACY_POLICY_VERSION, terms: undefined }))
  })

  it('si la versión vigente cambia mientras está en el paso, el visto bueno anterior ya no vale', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    await user.click(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ }))
    expect(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ })).toBeChecked()

    queryClient.setQueryData<User>(['user'], { ...serverSession, currentPrivacyPolicyVersion: '7.0' })

    await waitFor(() => expect(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ })).not.toBeChecked())
    expect(screen.getByText('Versión 7.0.')).toBeInTheDocument()
  })

  it('si el servidor falla muestra el error y se queda en el paso', async () => {
    authApi.acceptPrivacyPolicy.mockRejectedValue(new ApiError('No pudimos registrar tu aceptación.', 500))
    const user = userEvent.setup()
    renderWizard(makeSessionUser())

    await heading('Tu privacidad')
    await user.click(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ }))
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos registrar tu aceptación.')
    expect(screen.getByRole('heading', { level: 1, name: 'Tu privacidad' })).toBeInTheDocument()
  })

  it('con la política ya aceptada la casilla viene marcada y solo avanza', async () => {
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    await heading('Tu privacidad')
    expect(screen.getByRole('checkbox', { name: /^He leído la política de privacidad/ })).toBeChecked()
    expect(screen.getByText(/Ya la aceptaste el 9 de diciembre de 2026/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Aceptar y continuar' }))

    expect(authApi.acceptPrivacyPolicy).not.toHaveBeenCalled()
    expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
  })
})

describe('Reanudación', () => {
  it('retoma el paso guardado en este navegador', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'household' }))
    renderWizard(acceptedPrivacy())

    expect(await heading('Tu hogar')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '6')
  })

  it('sin nada guardado y con la política aceptada (otro equipo) retoma tras la privacidad, en instalar y avisos', async () => {
    renderWizard(acceptedPrivacy())

    expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '4')
  })

  it('la app instalada (otra ventana, sin lo guardado en Safari) inicia sesión y cae justo en instalar y avisos, ya instalada', async () => {
    // Nada en localStorage: es el almacenamiento propio de la app instalada.
    window.localStorage.clear()
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(display-mode: standalone)',
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    try {
      renderWizard(acceptedPrivacy())

      expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
      expect(screen.getByText(/Ya está instalada/)).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('aunque el navegador recuerde un paso posterior, sin política aceptada vuelve a la privacidad', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'visits' }))
    renderWizard(makeSessionUser())

    expect(await heading('Tu privacidad')).toBeInTheDocument()
  })

  it('el paso guardado de otra persona no se usa', async () => {
    window.localStorage.setItem(onboardingStorageKey('otra-persona'), JSON.stringify({ step: 'visits' }))
    renderWizard(makeSessionUser())

    expect(await heading(/Te damos la bienvenida/)).toBeInTheDocument()
  })
})

describe('Pasos de vehículos y visitas', () => {
  it('sin vehículos explica el beneficio y ofrece registrar el primero', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'vehicles' }))
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    expect(await screen.findByText('Todavía no registras ningún vehículo')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Registrar un vehículo' }))
    expect(screen.getByRole('dialog', { name: 'Registrar vehículo' })).toBeInTheDocument()
  })

  it('con vehículos ya registrados los muestra y deja continuar', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'vehicles' }))
    vehicleApi.getVehicles.mockResolvedValue([{ id: 'v1', plate: 'ABCD12', brand: 'Toyota', model: 'Yaris', color: 'Rojo' }])
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    const list = await screen.findByRole('list', { name: 'Tus vehículos' })
    expect(within(list).getByRole('img', { name: 'Patente ABCD12' })).toBeInTheDocument()
    expect(within(list).getByText('Toyota · Yaris · Rojo')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(await heading('Tu hogar')).toBeInTheDocument()
  })

  it('si no se pueden cargar los vehículos ofrece reintentar', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'vehicles' }))
    vehicleApi.getVehicles.mockRejectedValueOnce(new Error('caído')).mockResolvedValueOnce([])
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar tus vehículos.')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Todavía no registras ningún vehículo')).toBeInTheDocument()
  })

  it('el paso de visitas explica el pase QR y deja crear la primera sin salir del asistente', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'visits' }))
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    expect(await screen.findByRole('list', { name: 'Cómo funciona' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Crear mi primera visita' }))
    await user.click(screen.getByRole('button', { name: 'Guardar visita' }))

    expect(await screen.findByText('Tu primera visita quedó creada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeInTheDocument()
  })
})

describe('Paso del hogar', () => {
  beforeEach(() => window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'household' })))

  const headOnly = (overrides: Parameters<typeof makeHousehold>[0] = {}) =>
    makeHousehold({ headUserId: ME_ID, canInvite: true, members: [makeMember({ id: ME_ID, name: 'Ana Rojas', email: null, isHead: true })], ...overrides })

  it('quien no es titular ve a su hogar y quién es el titular, sin formulario, solicitudes ni invitar', async () => {
    renderWizard(acceptedPrivacy({ isHouseholdHead: false }))

    expect(await heading('Tu hogar')).toBeInTheDocument()
    const members = await screen.findByRole('list', { name: 'Personas de tu hogar' })
    expect(within(members).getByText('Camila Rojas')).toBeInTheDocument()
    expect(within(members).getByText('Titular')).toBeInTheDocument()
    expect(within(members).getByText('Tú')).toBeInTheDocument()
    expect(screen.getByText('Camila Rojas es el titular del hogar.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Invitar/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Solicitudes para sumar a tu hogar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
  })

  it('el titular sin nadie más ve la invitación como acción principal y la explica como una solicitud', async () => {
    familyApi.getMyFamily.mockResolvedValue(headOnly())
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    expect(await heading('Invita a tu hogar')).toBeInTheDocument()
    expect(screen.getByText(/La administración revisa cada solicitud y, si la aprueba/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ahora no' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Invitar a un familiar' }))
    expect(await screen.findByRole('dialog', { name: 'Invitar a un familiar' })).toBeInTheDocument()
  })

  it('usa el conteo del servidor para el "N de M": 2 miembros + 1 solicitud pendiente son 3 de 4', async () => {
    familyApi.getMyFamily.mockResolvedValue(
      headOnly({
        members: [makeMember({ id: ME_ID, name: 'Ana Rojas', isHead: true }), makeMember({ id: 'otro', name: 'Pedro', isHead: false, status: 'pending', email: null })],
        invitations: [makeInvitation({ id: 'i1', name: 'Luz Rojas' })],
      }),
    )
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    expect(await screen.findByText('3 de 4 personas')).toBeInTheDocument()
  })

  it('el titular ve sus solicitudes con su estado y, con solicitudes pendientes, ya no se le empuja a invitar ni a saltarse el paso', async () => {
    familyApi.getMyFamily.mockResolvedValue(
      headOnly({
        invitations: [
          makeInvitation({ id: 'i1', name: 'Luz Rojas' }),
          makeInvitation({ id: 'i2', name: 'Ana Soto', status: 'rejected', decidedAt: '2026-12-03T10:00:00Z', rejectionReason: 'Ya tiene cuenta' }),
        ],
      }),
    )
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    const requests = await screen.findByRole('list', { name: 'Solicitudes para sumar a tu hogar' })
    expect(within(requests).getByText('Esperando aprobación de la administración')).toBeInTheDocument()
    expect(within(requests).getByText(/Rechazada: Ya tiene cuenta/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Invitar a otra persona' })).toBeInTheDocument()
  })

  it('cancela una solicitud pendiente con confirmación', async () => {
    familyApi.getMyFamily.mockResolvedValue(headOnly({ invitations: [makeInvitation({ id: 'i1', name: 'Luz Rojas' })] }))
    familyApi.cancelHouseholdInvitation.mockResolvedValue({ id: 'i1', decidedAt: null })
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    await user.click(await screen.findByRole('button', { name: 'Cancelar la solicitud de Luz Rojas' }))
    await user.click(await screen.findByRole('button', { name: 'Cancelar solicitud' }))

    await waitFor(() => expect(familyApi.cancelHouseholdInvitation).toHaveBeenCalledWith('i1'))
  })

  it('el titular con el hogar completo (según el servidor) ve el aviso del tope y no puede invitar', async () => {
    familyApi.getMyFamily.mockResolvedValue(
      makeHousehold({
        headUserId: ME_ID,
        canInvite: true,
        maxMembers: 2,
        members: [makeMember({ id: ME_ID, name: 'Ana Rojas', isHead: true }), makeMember({ id: 'otro', name: 'Pedro', isHead: false })],
      }),
    )
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    expect(await screen.findByText(/ya llegó al máximo de 2 personas, contando las solicitudes pendientes/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Invitar/ })).not.toBeInTheDocument()
    expect(screen.getByText('2 de 2 personas')).toBeInTheDocument()
  })

  it('una solicitud pendiente también llena el hogar: cuenta contra el tope aunque aún no haya cuenta', async () => {
    familyApi.getMyFamily.mockResolvedValue(
      headOnly({ maxMembers: 2, invitations: [makeInvitation({ id: 'i1' })] }),
    )
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    expect(await screen.findByText('2 de 2 personas')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Invitar/ })).not.toBeInTheDocument()
  })

  it('los pendientes de activar traen "Reenviar" solo para el titular; un 429 muestra el mensaje del servidor', async () => {
    familyApi.getMyFamily.mockResolvedValue(
      headOnly({
        members: [makeMember({ id: ME_ID, name: 'Ana Rojas', isHead: true }), makeMember({ id: 'otro', name: 'Pedro', isHead: false, status: 'pending', email: null })],
      }),
    )
    familyApi.resendFamilyMemberActivation.mockRejectedValueOnce(new ApiError('Ya se enviaron 3 correos a esta cuenta hoy.', 429)).mockResolvedValueOnce(undefined)
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy({ isHouseholdHead: true }))

    // Sin correo (viene null) la fila se ve bien igual.
    expect(await screen.findByText('Falta activar la cuenta')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reenviar el correo a Pedro' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Ya se enviaron 3 correos a esta cuenta hoy.'))

    await user.click(screen.getByRole('button', { name: 'Reenviar el correo a Pedro' }))
    // Dentro del asistente el éxito se confirma en la fila, sin aviso flotante.
    expect(await screen.findByText('Correo reenviado')).toBeInTheDocument()
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(familyApi.resendFamilyMemberActivation).toHaveBeenCalledWith('otro')
  })

  it('sin hogar asignado lo explica y deja continuar', async () => {
    familyApi.getMyFamily.mockResolvedValue(null)
    renderWizard(acceptedPrivacy())

    expect(await screen.findByText('Todavía no tienes un hogar asignado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled()
  })

  it('si falla la carga ofrece reintentar', async () => {
    familyApi.getMyFamily.mockRejectedValueOnce(new Error('caído')).mockResolvedValueOnce(makeHousehold())
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar tu hogar.')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('list', { name: 'Personas de tu hogar' })).toBeInTheDocument()
  })
})

describe('Paso final: terminar', () => {
  beforeEach(() => window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'done' })))

  it('resume lo configurado y lo pendiente, y deja volver al paso que falta', async () => {
    vehicleApi.getVehicles.mockResolvedValue([])
    visitApi.getVisits.mockResolvedValue([{ id: 'v1' }])
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy({ phone: '+56912345678' }))

    expect(await heading('Casi listo')).toBeInTheDocument()
    const summary = await screen.findByRole('list', { name: 'Resumen de tu configuración' })
    expect(within(summary).getByText('Aceptaste la política de privacidad y los términos de uso.')).toBeInTheDocument()
    expect(within(summary).getByText('Aún no registras ninguno.')).toBeInTheDocument()
    expect(within(summary).getByText('1 visita creada.')).toBeInTheDocument()

    await user.click(within(summary).getByRole('button', { name: 'Completar: Tus vehículos' }))
    expect(await heading('Registra tus vehículos')).toBeInTheDocument()
  })

  it('el resumen incluye instalación y avisos, leída del navegador en vivo, y deja volver a ese paso', async () => {
    channelState.current = makeChannel({ status: 'ready' })
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy({ phone: '+56912345678' }))

    const summary = await screen.findByRole('list', { name: 'Resumen de tu configuración' })
    expect(within(summary).getByText('Falta instalar Vigilia y activar los avisos.')).toBeInTheDocument()
    await user.click(within(summary).getByRole('button', { name: 'Completar: Instalación y avisos' }))
    expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
  })

  it('si los avisos no están disponibles en este equipo la fila no cuenta como pendiente', async () => {
    channelState.current = makeChannel({ status: 'unsupported' })
    vehicleApi.getVehicles.mockResolvedValue([{ id: 'v1', plate: 'ABCD12' }])
    visitApi.getVisits.mockResolvedValue([{ id: 'v1' }])
    renderWizard(acceptedPrivacy({ phone: '+56912345678', isHouseholdHead: false }))

    expect(await heading('Todo listo')).toBeInTheDocument()
    const summary = screen.getByRole('list', { name: 'Resumen de tu configuración' })
    expect(within(summary).getByText('Los avisos no están disponibles en este equipo.')).toBeInTheDocument()
    expect(within(summary).getByText(/\(no disponible\)/)).toBeInTheDocument()
    expect(within(summary).queryByRole('button', { name: 'Completar: Instalación y avisos' })).not.toBeInTheDocument()
  })

  it('"Ir a mi panel" llama a complete y lleva al panel del residente', async () => {
    vehicleApi.getVehicles.mockResolvedValue([{ id: 'v1', plate: 'ABCD12' }])
    visitApi.getVisits.mockResolvedValue([{ id: 'v1' }])
    const user = userEvent.setup()
    const { queryClient } = renderWizard(acceptedPrivacy({ phone: '+56912345678' }))

    await user.click(await screen.findByRole('button', { name: 'Ir a mi panel' }))

    await waitFor(() => expect(authApi.completeOnboarding).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('heading', { name: 'Panel residente' })).toBeInTheDocument()
    expect(queryClient.getQueryData<User>(['user'])?.onboardingCompletedAt).toEqual(expect.any(String))
    expect(window.localStorage.getItem(onboardingStorageKey(ME_ID))).toBeNull()
  })

  it('si el servidor responde 409 (política sin aceptar) vuelve al paso de privacidad con un aviso', async () => {
    authApi.completeOnboarding.mockRejectedValue(new ApiError('Antes de terminar tienes que aceptar la política de privacidad.', 409))
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    await user.click(await screen.findByRole('button', { name: 'Ir a mi panel' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Antes de terminar tienes que aceptar la política de privacidad.'))
    expect(await heading('Tu privacidad')).toBeInTheDocument()
  })

  it('un error genérico se muestra en el mismo paso', async () => {
    authApi.completeOnboarding.mockRejectedValue(new ApiError('Servicio no disponible', 503))
    const user = userEvent.setup()
    renderWizard(acceptedPrivacy())

    await user.click(await screen.findByRole('button', { name: 'Ir a mi panel' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Servicio no disponible')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Casi listo|Todo listo/)
  })
})

describe('Paso de reconocimiento en el acceso en el asistente', () => {
  const offered = (overrides: Record<string, unknown> = {}) => vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire(overrides) })

  beforeEach(() => {
    vi.mocked(api.get).mockReset()
  })

  it('con la función ofrecida el asistente tiene 9 pasos y el nuevo va después de instalar y avisos', async () => {
    offered()
    renderWizard(makeSessionUser())

    await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 1 de 9: Bienvenida'))
    expect(within(screen.getByRole('main')).getByText('Te damos la bienvenida, Ana')).toBeInTheDocument()
  })

  it('desde instalar y avisos, Continuar lleva al paso del rostro (5 de 9)', async () => {
    offered()
    renderWizard(acceptedPrivacy())

    expect(await heading('Instala Vigilia y activa los permisos')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '9'))
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))

    expect(await heading('Reconocimiento en el acceso')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 5 de 9: Reconocimiento en el acceso')
    // "Ahora no" sigue con vehículos.
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))
    expect(await heading(/vehículos/i)).toBeInTheDocument()
  })

  it('con la función apagada o sin estado siguen siendo 8 pasos', async () => {
    offered({ enabled: false })
    renderWizard(makeSessionUser())

    expect(await heading('Te damos la bienvenida, Ana')).toBeInTheDocument()
    await waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalled())
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 1 de 8: Bienvenida')
  })

  it('si quedó guardado el paso del rostro y se ofrece, retoma ahí', async () => {
    offered()
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'face' }))
    renderWizard(acceptedPrivacy())

    expect(await heading('Reconocimiento en el acceso')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '5')
  })

  it('si quedó guardado el paso del rostro y ya no se ofrece, cae en el siguiente paso válido (vehículos)', async () => {
    offered({ enabled: false })
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'face' }))
    renderWizard(acceptedPrivacy())

    expect(await heading(/vehículos/i)).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '8')
    // Con la función apagada se sigue en el siguiente paso, pero lo guardado se conserva hasta que la persona avance.
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(loadOnboardingStep(ME_ID)).toBe('face')
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))
    await waitFor(() => expect(loadOnboardingStep(ME_ID)).toBe('household'))
  })

  it('si quedó guardado el paso del rostro y el estado falla, cae en vehículos pero conserva `face` guardado hasta que la persona avance', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('sin conexión'))
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'face' }))
    renderWizard(acceptedPrivacy())

    expect(await heading(/vehículos/i)).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(loadOnboardingStep(ME_ID)).toBe('face')

    // Al avanzar por su cuenta, el guardado sigue a la persona.
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))
    await waitFor(() => expect(loadOnboardingStep(ME_ID)).toBe('household'))
  })

  it('mientras el estado carga muestra "Retomando donde quedaste…" y no sobrescribe lo guardado', async () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => undefined))
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'face' }))
    renderWizard(acceptedPrivacy())

    expect(await screen.findByText('Retomando donde quedaste…')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(loadOnboardingStep(ME_ID)).toBe('face')
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('con el estado resuelto el aviso "Retomando…" desaparece: ofrecido va al paso, con error o apagado sigue en vehículos', async () => {
    offered()
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'face' }))
    const first = renderWizard(acceptedPrivacy())
    expect(await heading('Reconocimiento en el acceso')).toBeInTheDocument()
    expect(screen.queryByText('Retomando donde quedaste…')).not.toBeInTheDocument()
    first.unmount()

    vi.mocked(api.get).mockRejectedValue(new Error('sin conexión'))
    renderWizard(acceptedPrivacy())
    expect(await heading(/vehículos/i)).toBeInTheDocument()
    expect(screen.queryByText('Retomando donde quedaste…')).not.toBeInTheDocument()
  })
})

describe('Rostro según la familia de la cuenta', () => {
  const wire = (overrides: Record<string, unknown> = {}) => vi.mocked(api.get).mockResolvedValue({ data: makeBiometricStateWire(overrides) })

  beforeEach(() => {
    vi.mocked(api.get).mockReset()
  })

  it('una cuenta sin familia tiene 8 pasos aunque el rostro se ofrezca', async () => {
    wire()
    renderWizard(makeSessionUser({ familyId: null }))

    expect(await heading('Te damos la bienvenida, Ana')).toBeInTheDocument()
    await waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalled())
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 1 de 8: Bienvenida')
  })

  it('sin familia, con el registro a medias, el paso se mantiene (9 pasos)', async () => {
    wire({ consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '2.0', current: true } })
    renderWizard(makeSessionUser({ familyId: null }))

    await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '9'))
  })

  it('sin familia, un paso del rostro guardado cae en vehículos', async () => {
    wire()
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'face' }))
    renderWizard(acceptedPrivacy({ familyId: null }))

    expect(await heading(/vehículos/i)).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '8')
  })

  it('el resumen final no trae la fila del rostro sin familia y sí con familia', async () => {
    window.localStorage.setItem(onboardingStorageKey(ME_ID), JSON.stringify({ step: 'done' }))
    wire()
    const first = renderWizard(acceptedPrivacy({ familyId: null, phone: '+56912345678' }))
    const summary = await screen.findByRole('list', { name: 'Resumen de tu configuración' })
    expect(within(summary).queryByText('Reconocimiento en el acceso')).not.toBeInTheDocument()
    first.unmount()

    renderWizard(acceptedPrivacy({ phone: '+56912345678' }))
    const withFamily = await screen.findByRole('list', { name: 'Resumen de tu configuración' })
    expect(await within(withFamily).findByText('Aún no lo configuras.')).toBeInTheDocument()
  })
})
