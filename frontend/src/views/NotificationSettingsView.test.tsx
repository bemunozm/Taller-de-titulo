import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import type { PlatformEnv } from '@/helpers/pushPlatform'
import { renderWithProviders } from '@/test/renderWithProviders'
import type {
  NotificationPreferenceEvent,
  NotificationPreferences,
  UpdateNotificationPreferencesBody,
} from '@/types/notificationSettings'
import { NotificationSettingsView } from './NotificationSettingsView'

const prefsApi = vi.hoisted(() => ({ getNotificationPreferences: vi.fn(), updateNotificationPreferences: vi.fn() }))
vi.mock('@/api/NotificationSettingsAPI', () => prefsApi)

const pushApi = vi.hoisted(() => ({
  getPushConfig: vi.fn(),
  listPushDevices: vi.fn(),
  registerPushDevice: vi.fn(),
  removePushDevice: vi.fn(),
  sendPushDeviceTest: vi.fn(),
  PUSH_TEST_UNREGISTERED: 410,
}))
vi.mock('@/api/PushAPI', () => pushApi)
// La lista que arma la app (con 'este equipo' ya marcado) sale de aquí: los casos entregan los equipos ya marcados.
vi.mock('@/services/pushDeviceSession', () => ({
  loadPushDevices: () => pushApi.listPushDevices(),
  registerThisDevice: (subscription: { toJSON: () => unknown }) => pushApi.registerPushDevice(subscription.toJSON()),
}))

const client = vi.hoisted(() => ({
  getBrowserPermission: vi.fn(),
  getCurrentSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
  unsubscribeFromPush: vi.fn(),
}))
vi.mock('@/services/pushClient', () => client)

const platform = vi.hoisted(() => ({ readPlatformEnv: vi.fn() }))
vi.mock('@/helpers/pushPlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/pushPlatform')>()),
  readPlatformEnv: platform.readPlatformEnv,
}))

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1' } }) }))

const DESKTOP_ENV: PlatformEnv = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126',
  platform: 'Win32',
  maxTouchPoints: 0,
  standalone: false,
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  isSecureContext: true,
}

function event(overrides: Partial<NotificationPreferenceEvent> & { key: string }): NotificationPreferenceEvent {
  return {
    topic: 'visits',
    label: overrides.key,
    description: '',
    urgency: 'info',
    inApp: { value: true, default: true, locked: false },
    push: { value: true, default: true, available: true },
    ...overrides,
  }
}

const DND = { enabled: false, from: '22:00', to: '07:00', allowUrgent: true, timeZone: 'America/Santiago', activeNow: false }

/** Lo que ve un residente: solo visitas, vehículos propios, citófono y cuenta. */
function residentView(): NotificationPreferences {
  return {
    topics: [
      { id: 'visits', label: 'Visitas' },
      { id: 'account', label: 'Cuenta' },
    ],
    events: [
      event({ key: 'visit.arrived', label: 'Llegó una visita', description: 'Llegó una visita que registró alguien de tu familia.' }),
      event({ key: 'visit.left', label: 'Salió una visita', push: { value: false, default: false, available: false } }),
      event({
        key: 'intercom.call',
        label: 'Llaman del citófono',
        urgency: 'needs-response',
        inApp: { value: true, default: true, locked: true },
      }),
      event({ key: 'account.changed', topic: 'account', label: 'Cambios en tu cuenta' }),
    ],
    doNotDisturb: DND,
  }
}

/** Lo que ve el conserje: temas de portería. */
function gateView(): NotificationPreferences {
  return {
    topics: [
      { id: 'visits', label: 'Visitas' },
      { id: 'vehicles-gate', label: 'Vehículos y portón' },
      { id: 'security', label: 'Seguridad' },
    ],
    events: [
      event({ key: 'visit.arrived', label: 'Llegó una visita' }),
      event({ key: 'vehicle.pending', topic: 'vehicles-gate', label: 'Vehículo esperando respuesta', inApp: { value: true, default: true, locked: true } }),
      event({ key: 'plate.read-allowed', topic: 'vehicles-gate', label: 'Lectura de patente permitida', inApp: { value: false, default: false, locked: false }, push: { value: false, default: false, available: false } }),
      event({ key: 'guardian.alert', topic: 'security', label: 'Alerta del Guardián', inApp: { value: true, default: true, locked: true } }),
    ],
    doNotDisturb: DND,
  }
}

const THIS_DEVICE = { id: 'dev-1', label: 'Chrome en Windows', createdAt: null, lastSeenAt: new Date().toISOString(), lastSuccessAt: null, current: true }
const SUBSCRIPTION = { endpoint: 'https://push.test/abc', toJSON: () => ({}) }

function stubViewport(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width') ? desktop : false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

/** Un equipo registrado y activo (el canal con la app cerrada ya funciona). */
function withActiveDevice() {
  client.getBrowserPermission.mockReturnValue('granted')
  client.getCurrentSubscription.mockResolvedValue(SUBSCRIPTION)
  pushApi.listPushDevices.mockResolvedValue([THIS_DEVICE])
}

const switchNamed = (name: string) => screen.findByRole('switch', { name })

/** Un "servidor" que guarda lo que recibe y lo devuelve, como el real. */
function serveFrom(initial: NotificationPreferences) {
  const server = structuredClone(initial)
  prefsApi.getNotificationPreferences.mockImplementation(async () => structuredClone(server))
  prefsApi.updateNotificationPreferences.mockImplementation(async (body: UpdateNotificationPreferencesBody) => {
    for (const change of body.preferences ?? []) {
      const target = server.events.find((item) => item.key === change.eventKey)
      if (!target) continue
      if (typeof change.inApp === 'boolean') target.inApp.value = change.inApp
      if (typeof change.push === 'boolean') target.push.value = change.push
    }
    if (body.doNotDisturb) server.doNotDisturb = { ...server.doNotDisturb, ...body.doNotDisturb }
    return structuredClone(server)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  stubViewport(true)
  platform.readPlatformEnv.mockReturnValue(DESKTOP_ENV)
  serveFrom(residentView())
  pushApi.getPushConfig.mockResolvedValue({ enabled: true, publicKey: 'clave' })
  pushApi.listPushDevices.mockResolvedValue([])
  client.getBrowserPermission.mockReturnValue('default')
  client.getCurrentSubscription.mockResolvedValue(null)
})

describe('Qué me avisan: contenido según la persona', () => {
  it('un residente ve SOLO lo que el servidor devolvió, agrupado por tema', async () => {
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByRole('heading', { name: 'Visitas' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Cuenta' })).toBeInTheDocument()
    expect(screen.getByText('Llegó una visita que registró alguien de tu familia.')).toBeInTheDocument()
    expect(screen.getByText('Llaman del citófono')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Vehículos y portón' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Seguridad' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Sistema' })).not.toBeInTheDocument()
    expect(screen.queryByText(/vehículo esperando respuesta/i)).not.toBeInTheDocument()
  })

  it('un conserje ve los temas de portería y seguridad que le corresponden', async () => {
    serveFrom(gateView())
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByRole('heading', { name: 'Vehículos y portón' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Seguridad' })).toBeInTheDocument()
    expect(screen.getByText('Alerta del Guardián')).toBeInTheDocument()
  })

  it('no promete correo, SMS ni resumen semanal (la maqueta anterior los mencionaba y no existen)', async () => {
    renderWithProviders(<NotificationSettingsView />)
    await screen.findByRole('heading', { name: 'Visitas' })

    expect(screen.queryByText(/correo|email|sms|resumen semanal/i)).not.toBeInTheDocument()
  })

  it('los textos visibles no usan jerga técnica ni rayas largas', async () => {
    renderWithProviders(<NotificationSettingsView />)
    await screen.findByRole('heading', { name: 'Visitas' })

    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/\bpush\b|\bpwa\b|service worker|suscripci|vapid/i)
    expect(text).not.toContain('—')
  })
})

describe('Qué me avisan: interruptores', () => {
  it('un aviso bloqueado muestra candado y "Siempre", sigue enfocable y NO se puede apagar', async () => {
    renderWithProviders(<NotificationSettingsView />)

    const locked = await switchNamed('Llaman del citófono, dentro de Vigilia')
    expect(locked).toHaveAttribute('aria-checked', 'true')
    expect(locked).toHaveAttribute('aria-disabled', 'true')
    expect(locked).not.toBeDisabled()
    expect(locked).toHaveAccessibleDescription('Siempre')

    await userEvent.click(locked)
    await userEvent.type(locked, '{Enter}')

    expect(locked).toHaveAttribute('aria-checked', 'true')
    expect(prefsApi.updateNotificationPreferences).not.toHaveBeenCalled()
  })

  it('los interruptores son role="switch" con estado y se manejan con el teclado', async () => {
    renderWithProviders(<NotificationSettingsView />)
    const arrived = await switchNamed('Llegó una visita, dentro de Vigilia')

    arrived.focus()
    await userEvent.keyboard(' ')

    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenCalledWith({
        preferences: [{ eventKey: 'visit.arrived', inApp: false }],
      }),
    )
    expect(arrived).toHaveAttribute('aria-checked', 'false')
  })

  it('guarda al instante, sin botón "Guardar", y muestra "Guardado"', async () => {
    renderWithProviders(<NotificationSettingsView />)
    const arrived = await switchNamed('Llegó una visita, dentro de Vigilia')

    await userEvent.click(arrived)

    expect(screen.queryByRole('button', { name: /guardar/i })).not.toBeInTheDocument()
    expect(await screen.findByText('Guardado')).toBeInTheDocument()
  })

  it('si no se pudo guardar, devuelve el interruptor y avisa con el motivo', async () => {
    prefsApi.updateNotificationPreferences.mockRejectedValue(new ApiError('No pudimos guardar el cambio. Inténtalo de nuevo.', 500))
    renderWithProviders(<NotificationSettingsView />)
    const arrived = await switchNamed('Llegó una visita, dentro de Vigilia')

    await userEvent.click(arrived)

    expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó el cambio. No pudimos guardar el cambio. Inténtalo de nuevo.')
    await waitFor(() => expect(arrived).toHaveAttribute('aria-checked', 'true'))
  })

  it('un aviso que nunca sale con la app cerrada no ofrece ese interruptor: dice "No se envía"', async () => {
    withActiveDevice()
    renderWithProviders(<NotificationSettingsView />)

    await switchNamed('Llegó una visita, con Vigilia cerrada')
    expect(screen.queryByRole('switch', { name: 'Salió una visita, con Vigilia cerrada' })).not.toBeInTheDocument()
    expect(screen.getByText('No se envía')).toBeInTheDocument()
  })

  it('un aviso apagado de fábrica se ve "Apagado" y se puede encender', async () => {
    serveFrom(gateView())
    renderWithProviders(<NotificationSettingsView />)

    const plate = await switchNamed('Lectura de patente permitida, dentro de Vigilia')
    expect(plate).toHaveAttribute('aria-checked', 'false')

    await userEvent.click(plate)

    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenCalledWith({
        preferences: [{ eventKey: 'plate.read-allowed', inApp: true }],
      }),
    )
  })
})

describe('Qué me avisan: canal con Vigilia cerrada', () => {
  it('sin equipos activos no muestra la columna de interruptores: explica cómo activarlo', async () => {
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByRole('button', { name: 'Activar avisos' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /con vigilia cerrada/i })).not.toBeInTheDocument()
    expect(screen.queryByText('Con Vigilia cerrada', { selector: 'span' })).not.toBeInTheDocument()
  })

  it('con un equipo activo aparece la segunda columna, con su resumen y el acceso a administrarlos', async () => {
    withActiveDevice()
    renderWithProviders(<NotificationSettingsView />)

    const toggle = await switchNamed('Llegó una visita, con Vigilia cerrada')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Con Vigilia cerrada: activo en 1 equipo')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Administrar equipos' })).toHaveAttribute('href', '/profile/notifications/devices')

    await userEvent.click(toggle)

    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenCalledWith({
        preferences: [{ eventKey: 'visit.arrived', push: false }],
      }),
    )
  })

  it('con el canal apagado en el servidor no se ofrece nada de "con la app cerrada" y no hay errores', async () => {
    pushApi.getPushConfig.mockResolvedValue({ enabled: false, publicKey: null })
    renderWithProviders(<NotificationSettingsView />)
    await screen.findByRole('heading', { name: 'Visitas' })

    await waitFor(() => expect(pushApi.getPushConfig).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/con vigilia cerrada/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Dentro de Vigilia', { selector: 'span' })).not.toBeInTheDocument()
  })

  it('iPhone sin instalar: la tarjeta lleva a la guía de instalación en vez de pedir permiso', async () => {
    platform.readPlatformEnv.mockReturnValue({ ...DESKTOP_ENV, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 })
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByText('Toca el botón Compartir')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
  })

  it('bloqueado en el navegador: da los pasos para permitirlo', async () => {
    client.getBrowserPermission.mockReturnValue('denied')
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByText('Abre los ajustes del sitio')).toBeInTheDocument()
  })
})

describe('Qué me avisan: No molestar (escritorio)', () => {
  it('muestra el bloque con activo, desde, hasta, "Lo urgente suena igual" y la nota del silencio del teléfono', async () => {
    renderWithProviders(<NotificationSettingsView />)

    const panel = await screen.findByRole('complementary', { name: 'No molestar' })
    expect(within(panel).getByRole('switch', { name: 'No molestar' })).toHaveAttribute('aria-checked', 'false')
    expect(within(panel).getByLabelText('Desde')).toHaveValue('22:00')
    expect(within(panel).getByLabelText('Hasta')).toHaveValue('07:00')
    expect(within(panel).getByRole('switch', { name: 'Lo urgente suena igual' })).toHaveAttribute('aria-checked', 'true')
    expect(within(panel).getByText(/su propio modo de silencio/i)).toBeInTheDocument()
  })

  it('al activarlo guarda el bloque completo y habilita las horas', async () => {
    renderWithProviders(<NotificationSettingsView />)
    const panel = await screen.findByRole('complementary', { name: 'No molestar' })
    expect(within(panel).getByLabelText('Desde')).toBeDisabled()

    await userEvent.click(within(panel).getByRole('switch', { name: 'No molestar' }))

    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenCalledWith({
        doNotDisturb: { enabled: true, from: '22:00', to: '07:00', allowUrgent: true },
      }),
    )
    expect(within(panel).getByLabelText('Desde')).toBeEnabled()
  })

  it('cambiar la hora o "Lo urgente suena igual" guarda al instante', async () => {
    serveFrom({ ...residentView(), doNotDisturb: { ...DND, enabled: true } })
    renderWithProviders(<NotificationSettingsView />)
    const panel = await screen.findByRole('complementary', { name: 'No molestar' })

    await userEvent.selectOptions(within(panel).getByLabelText('Desde'), '23:30')
    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenLastCalledWith({
        doNotDisturb: { enabled: true, from: '23:30', to: '07:00', allowUrgent: true },
      }),
    )

    await userEvent.click(within(panel).getByRole('switch', { name: 'Lo urgente suena igual' }))
    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenLastCalledWith({
        doNotDisturb: { enabled: true, from: '23:30', to: '07:00', allowUrgent: false },
      }),
    )
  })

  it('un inicio igual al término se rechaza aquí mismo, sin llamar al servidor', async () => {
    serveFrom({ ...residentView(), doNotDisturb: { ...DND, enabled: true } })
    renderWithProviders(<NotificationSettingsView />)
    const panel = await screen.findByRole('complementary', { name: 'No molestar' })

    await userEvent.selectOptions(within(panel).getByLabelText('Hasta'), '22:00')

    expect(await within(panel).findByRole('alert')).toHaveTextContent('El inicio y el término no pueden ser iguales.')
    expect(prefsApi.updateNotificationPreferences).not.toHaveBeenCalled()
  })

  it('conserva una hora guardada que no es múltiplo de 30 minutos', async () => {
    serveFrom({ ...residentView(), doNotDisturb: { ...DND, enabled: true, from: '22:15' } })
    renderWithProviders(<NotificationSettingsView />)
    const panel = await screen.findByRole('complementary', { name: 'No molestar' })

    expect(within(panel).getByLabelText('Desde')).toHaveValue('22:15')
  })

  it('si el servidor rechaza el cambio, "No molestar" vuelve a como estaba', async () => {
    prefsApi.updateNotificationPreferences.mockRejectedValue(new ApiError('"No molestar" necesita un horario con inicio y término distintos', 400))
    renderWithProviders(<NotificationSettingsView />)
    const panel = await screen.findByRole('complementary', { name: 'No molestar' })
    const toggle = within(panel).getByRole('switch', { name: 'No molestar' })

    await userEvent.click(toggle)

    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    expect(await screen.findByText(/no se guardó el cambio/i)).toBeInTheDocument()
  })
})

describe('Qué me avisan: celular', () => {
  beforeEach(() => stubViewport(false))

  it('un canal a la vez: selector arriba y los avisos con un solo interruptor cada uno', async () => {
    withActiveDevice()
    renderWithProviders(<NotificationSettingsView />)

    const group = await screen.findByRole('group', { name: 'Canal de los avisos' })
    expect(within(group).getByRole('button', { name: 'Dentro de Vigilia' })).toHaveAttribute('aria-pressed', 'true')
    expect(await switchNamed('Llegó una visita, dentro de Vigilia')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Llegó una visita, con Vigilia cerrada' })).not.toBeInTheDocument()

    await userEvent.click(within(group).getByRole('button', { name: 'Con la app cerrada' }))

    expect(await switchNamed('Llegó una visita, con Vigilia cerrada')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Llegó una visita, dentro de Vigilia' })).not.toBeInTheDocument()
  })

  it('la pestaña "Con la app cerrada" sin equipos muestra cómo activarlo, no interruptores inútiles', async () => {
    renderWithProviders(<NotificationSettingsView />)
    const group = await screen.findByRole('group', { name: 'Canal de los avisos' })

    await userEvent.click(within(group).getByRole('button', { name: 'Con la app cerrada' }))

    expect(await screen.findByRole('button', { name: 'Activar avisos' })).toBeInTheDocument()
    expect(screen.getByText(/activa los avisos con vigilia cerrada en este equipo/i)).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /con vigilia cerrada/i })).not.toBeInTheDocument()
  })

  it('con el canal apagado en el servidor no hay selector de canal', async () => {
    pushApi.getPushConfig.mockResolvedValue({ enabled: false, publicKey: null })
    renderWithProviders(<NotificationSettingsView />)
    await screen.findByRole('heading', { name: 'Visitas' })

    await waitFor(() => expect(pushApi.getPushConfig).toHaveBeenCalled())
    expect(screen.queryByRole('group', { name: 'Canal de los avisos' })).not.toBeInTheDocument()
  })

  it('"No molestar" va en una barra con su resumen que abre una hoja inferior', async () => {
    renderWithProviders(<NotificationSettingsView />)

    const bar = await screen.findByRole('button', { name: /no molestar/i })
    expect(bar).toHaveTextContent('Apagado')
    expect(screen.queryByRole('complementary', { name: 'No molestar' })).not.toBeInTheDocument()

    await userEvent.click(bar)

    const dialog = await screen.findByRole('dialog', { name: 'No molestar' })
    await userEvent.click(within(dialog).getByRole('switch', { name: 'No molestar' }))
    await waitFor(() =>
      expect(prefsApi.updateNotificationPreferences).toHaveBeenCalledWith({
        doNotDisturb: { enabled: true, from: '22:00', to: '07:00', allowUrgent: true },
      }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Listo' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('el resumen de la barra refleja el horario activo', async () => {
    serveFrom({ ...residentView(), doNotDisturb: { ...DND, enabled: true } })
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByRole('button', { name: /no molestar/i })).toHaveTextContent('22:00 a 07:00 · Lo urgente suena igual')
  })
})

describe('Qué me avisan: estados', () => {
  it('mientras carga muestra un estado accesible, no una pantalla vacía', () => {
    prefsApi.getNotificationPreferences.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<NotificationSettingsView />)

    expect(screen.getByText('Cargando tus preferencias de avisos')).toBeInTheDocument()
  })

  it('si falla la carga, lo dice y deja reintentar', async () => {
    prefsApi.getNotificationPreferences.mockRejectedValueOnce(new ApiError('No pudimos cargar tus preferencias de avisos.', 500))
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar tus preferencias')

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('heading', { name: 'Visitas' })).toBeInTheDocument()
  })

  it('sin avisos para la persona, lo dice en vez de dejar la pantalla en blanco', async () => {
    prefsApi.getNotificationPreferences.mockResolvedValue({ topics: [], events: [], doNotDisturb: DND })
    renderWithProviders(<NotificationSettingsView />)

    expect(await screen.findByText('No hay avisos para configurar')).toBeInTheDocument()
  })

  it('el encabezado lleva a Mi perfil y a "Dónde recibo avisos"', async () => {
    renderWithProviders(<NotificationSettingsView />, { route: '/profile/notifications' })
    await screen.findByRole('heading', { name: 'Visitas' })

    expect(screen.getByRole('link', { name: /mi perfil/i })).toHaveAttribute('href', '/my-profile')
    expect(screen.getByRole('link', { name: 'Dónde recibo avisos' })).toHaveAttribute('href', '/profile/notifications/devices')
    expect(screen.getByRole('link', { name: 'Qué me avisan' })).toHaveAttribute('aria-current', 'page')
  })
})
