import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dismissedReminderKey } from '@/helpers/onboarding'
import { accessUser } from '@/test/accessUsers'
import { makeBiometricStateWire } from '@/test/biometricsFixtures'
import { isoAgo, isoIn, makeAdminHome, makeChanges, makeCleanSystem, makeHousehold, makeHouseholdVehicles } from '@/test/homeFixtures'
import { makeHousehold as makeMyHousehold } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { DashboardView } from './DashboardView'

const apiMock = vi.hoisted(() => ({ get: vi.fn() }))
// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const authState = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: authState.user }) }))

vi.mock('@/services/WebSocketService', () => ({
  webSocketService: {
    onNotification: () => () => undefined,
    onAnomalyHighlight: () => () => undefined,
    onAnomalyUpdated: () => () => undefined,
  },
}))

const ADMIN_PERMISSIONS = [
  'admin.dashboard',
  'condominium.view-all',
  'detections.read',
  'cameras.read',
  'visits.read',
  'visits.create',
  'visits.validate-qr',
  'vehicles.read',
  'audit.read',
  'users.read',
  'users.update',
  'units.read',
  'families.read',
]

function signIn(permissions: ReadonlyArray<string> = ADMIN_PERMISSIONS, roleName = 'Administrador') {
  authState.user = { id: 'admin-1', name: 'Pedro Soto', ...accessUser(roleName, permissions) }
}

/** Mientras llega el resumen cada tarjeta muestra siluetas; las pruebas esperan a que terminen. */
async function renderLoaded() {
  const rendered = renderWithProviders(<DashboardView />)
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 4000 })
  return rendered
}

beforeEach(() => {
  vi.clearAllMocks()
  signIn()
})

describe('DashboardView (Inicio de Administración)', () => {
  it('con pendientes: los lista de más grave a menos y lleva a donde se resuelven', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    const attention = await screen.findByRole('region', { name: /Requiere tu atención/ })
    expect(within(attention).getByLabelText('5 pendientes')).toBeInTheDocument()
    const rows = within(attention).getAllByRole('listitem')
    expect(rows).toHaveLength(5)
    expect(within(rows[0]).getByText('Un vehículo espera en el portón')).toBeInTheDocument()
    expect(within(rows[1]).getByText('El portón vehicular no responde')).toBeInTheDocument()

    expect(within(attention).getByRole('link', { name: /Responder/ })).toHaveAttribute('href', '/traceability/attempt-1')
    expect(within(attention).getByRole('link', { name: /Revisar/ })).toHaveAttribute('href', '/traceability?tab=alerts')
    expect(within(attention).getByRole('link', { name: /Ver cuentas/ })).toHaveAttribute('href', '/settings/users')
    expect(screen.queryByText('Todo en orden')).not.toBeInTheDocument()
  })

  it('en celular se ven tres filas y "Ver los otros 2" abre el resto en el lugar', async () => {
    const user = userEvent.setup()
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    const attention = await screen.findByRole('region', { name: /Requiere tu atención/ })
    const rows = within(attention).getAllByRole('listitem')
    // jsdom no aplica el CSS: la clase `max-lg:hidden` es lo que oculta las filas 4 y 5 en pantallas chicas.
    expect(rows.map((row) => row.className.includes('max-lg:hidden'))).toEqual([false, false, false, true, true])

    const toggle = within(attention).getByRole('button', { name: 'Ver los otros 2' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)

    expect(within(attention).getByRole('button', { name: 'Ver menos' })).toHaveAttribute('aria-expanded', 'true')
    expect(within(attention).getAllByRole('listitem').some((row) => row.className.includes('max-lg:hidden'))).toBe(false)
  })

  it('sin pendientes muestra una sola tarjeta "Todo en orden"', async () => {
    apiMock.get.mockResolvedValue({
      data: makeAdminHome({ attention: { ok: true, data: [] }, system: { ok: true, data: makeCleanSystem() } }),
    })
    await renderLoaded()

    expect(await screen.findByRole('heading', { name: 'Todo en orden' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Requiere tu atención' })).not.toBeInTheDocument()
  })

  describe('"Todo en orden" solo afirma lo que sabe', () => {
    const NO_PENDING = { attention: { ok: true, data: [] } }

    it('sin pendientes y con el sistema limpio: "Todo en orden" y que todo funciona', async () => {
      apiMock.get.mockResolvedValue({ data: makeAdminHome({ ...NO_PENDING, system: { ok: true, data: makeCleanSystem() } }) })
      await renderLoaded()

      expect(screen.getByRole('heading', { name: 'Todo en orden' })).toBeInTheDocument()
      expect(screen.getByText(/Cámaras, lectura de patentes, portón y puerta funcionan/)).toBeInTheDocument()
    })

    it('sin pendientes pero con un módulo caído (dentro de la gracia): texto neutro, sin decir que funciona', async () => {
      apiMock.get.mockResolvedValue({
        data: makeAdminHome({
          ...NO_PENDING,
          system: {
            ok: true,
            data: makeCleanSystem({
              accessPoints: [{ id: 'gate-1', name: 'Portón vehicular', kind: 'vehicular', connected: false, since: isoAgo(1) }],
            }),
          },
        }),
      })
      await renderLoaded()

      expect(screen.getByRole('heading', { name: 'Nada pendiente de revisar' })).toBeInTheDocument()
      expect(screen.queryByText('Todo en orden')).not.toBeInTheDocument()
      expect(screen.queryByText(/portón y puerta funcionan/)).not.toBeInTheDocument()
    })

    it('sin pendientes y con el sistema fallido: texto neutro también', async () => {
      apiMock.get.mockResolvedValue({ data: makeAdminHome({ ...NO_PENDING, system: { ok: false } }) })
      await renderLoaded()

      expect(screen.getByRole('heading', { name: 'Nada pendiente de revisar' })).toBeInTheDocument()
      expect(screen.queryByText(/portón y puerta funcionan/)).not.toBeInTheDocument()
    })
  })

  it('el saludo lleva el nombre del condominio; sin nombre, solo la fecha', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome({ condominiumName: 'San Lorenzo' }) })
    const { unmount } = await renderLoaded()
    expect(screen.getByText(/^Condominio San Lorenzo · /)).toBeInTheDocument()
    // La fecha va en minúscula tras el nombre ("· miércoles 9 de diciembre").
    expect(screen.getByText(/^Condominio San Lorenzo · [a-záéíóú]/)).toBeInTheDocument()
    unmount()

    for (const body of [makeAdminHome({ condominiumName: null }), makeAdminHome()]) {
      apiMock.get.mockResolvedValue({ data: body })
      const rendered = await renderLoaded()
      expect(screen.queryByText(/Condominio/)).not.toBeInTheDocument()
      rendered.unmount()
    }
  })

  it('"Ahora en portería": sin apertura a mano hoy dice "Ninguna hoy" y sin casa la próxima llegada solo trae la hora', async () => {
    apiMock.get.mockResolvedValue({
      data: makeAdminHome({
        gate: {
          ok: true,
          data: { insideNow: 0, awaitingResponse: 0, expectedLaterToday: 2, nextArrival: { at: isoIn(1800), unit: null }, lastManualOpening: null },
        },
      }),
    })
    await renderLoaded()

    const gate = screen.getByRole('region', { name: 'Ahora en portería' })
    expect(within(gate).getByText('Ninguna hoy')).toBeInTheDocument()
    const next = within(gate).getByText('Próxima llegada').nextElementSibling
    expect(next?.textContent).toMatch(/^\d{2}:\d{2}$/)
  })

  it('"Tu condominio": casas con y sin familia suman el total y "Todas con familia" solo si no falta ninguna', async () => {
    const base = makeAdminHome() as { community: { ok: true; data: Record<string, unknown> } }
    apiMock.get.mockResolvedValue({
      data: makeAdminHome({
        community: { ok: true, data: { ...base.community.data, units: { total: 10, withFamily: 10, withoutFamily: 0 } } },
      }),
    })
    await renderLoaded()

    expect(within(screen.getByRole('region', { name: 'Tu condominio' })).getByText('Todas con familia')).toBeInTheDocument()
  })

  it('si los pendientes no cargaron NO dice "Todo en orden": dice que no pudo y deja reintentar', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome({ attention: { ok: false } }) })
    await renderLoaded()

    const attention = await screen.findByRole('region', { name: 'Requiere tu atención' })
    expect(within(attention).getByText('No pudimos cargar esta parte')).toBeInTheDocument()
    expect(screen.queryByText('Todo en orden')).not.toBeInTheDocument()
  })

  it('una sección fallida muestra su error con Reintentar y las demás siguen sirviendo', async () => {
    const user = userEvent.setup()
    apiMock.get.mockResolvedValue({ data: makeAdminHome({ today: { ok: false } }) })
    await renderLoaded()

    const today = await screen.findByRole('region', { name: 'Hoy' })
    expect(within(today).getByRole('alert')).toHaveTextContent('No pudimos cargar esta parte')
    // Nada de ceros de mentira donde falló.
    expect(within(today).queryByText('0')).not.toBeInTheDocument()
    expect(within(today).queryByText('Pasos por el acceso')).not.toBeInTheDocument()

    // El resto de Inicio sigue: el estado del sistema y la semana (que viajan por separado).
    expect(within(screen.getByRole('region', { name: 'Estado del sistema' })).getByText('Video de las cámaras')).toBeInTheDocument()
    expect(within(today).getByRole('heading', { name: 'Pasos por día, últimos 7 días' })).toBeInTheDocument()
    expect(within(today).getByText('Hoy es una cifra parcial: el día termina a medianoche.')).toBeInTheDocument()

    expect(apiMock.get).toHaveBeenCalledTimes(1)
    await user.click(within(today).getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2))
  })

  it('las cifras de hoy comparan con ayer a la misma hora y la semana trae un texto alternativo', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    const today = await screen.findByRole('region', { name: 'Hoy' })
    expect(within(today).getByText('Pasos por el acceso').parentElement).toHaveTextContent('184')
    expect(within(today).getByText('112 entradas y 72 salidas')).toBeInTheDocument()
    expect(within(today).getByText('ayer a esta hora: 150')).toBeInTheDocument()
    expect(within(today).getByText('ayer a esta hora: 1')).toBeInTheDocument()
    expect(within(today).getByText('08:00 a 09:00 · 31 pasos')).toBeInTheDocument()
    expect(within(today).getByText('1 h 20 min')).toBeInTheDocument()
    // Las barras son decorativas; los mismos datos van en una tabla para lectores de pantalla.
    const table = within(today).getByRole('table', { name: 'Pasos por día, últimos 7 días' })
    expect(within(table).getAllByRole('row')).toHaveLength(8)
  })

  it('una estadía sin dato dice "Sin dato", no 0', async () => {
    const base = makeAdminHome() as { today: { ok: true; data: Record<string, unknown> } }
    apiMock.get.mockResolvedValue({
      data: makeAdminHome({ today: { ok: true, data: { ...base.today.data, typicalStayMinutes: null, peak: null } } }),
    })
    await renderLoaded()

    const today = await screen.findByRole('region', { name: 'Hoy' })
    expect(within(today).getByText('Sin dato')).toBeInTheDocument()
    expect(within(today).getByText('Sin movimiento todavía')).toBeInTheDocument()
  })

  it('el estado del sistema usa frases simples y no muestra detalles técnicos', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    const system = await screen.findByRole('region', { name: 'Estado del sistema' })
    expect(within(system).getByText('6 de 6 cámaras registradas')).toBeInTheDocument()
    expect(within(system).getByText('Con fallas')).toBeInTheDocument()
    expect(within(system).getByText('Sin conexión')).toBeInTheDocument()
    expect(within(system).getByText('Conectada')).toBeInTheDocument()
    expect(within(system).getByText('Encendido')).toBeInTheDocument()
    expect(system.textContent ?? '').not.toMatch(/wifi|firmware|rssi/i)
  })

  it('el pendiente del portón lleva a la tarjeta del estado del sistema, en la misma página', async () => {
    const user = userEvent.setup()
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    const attention = await screen.findByRole('region', { name: /Requiere tu atención/ })
    const link = within(attention).getByRole('link', { name: /Ver el estado/ })
    expect(link).toHaveAttribute('href', '#home-system')
    const scrollIntoView = vi.fn()
    const heading = screen.getByRole('heading', { name: 'Estado del sistema' })
    heading.scrollIntoView = scrollIntoView
    await user.click(link)
    expect(scrollIntoView).toHaveBeenCalled()
    expect(heading).toHaveFocus()
  })

  it('"Últimos cambios" solo aparece con audit.read y si el servidor la mandó', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome({ changes: { ok: true, data: makeChanges() } }) })
    await renderLoaded()

    const changes = await screen.findByRole('region', { name: 'Últimos cambios' })
    // La misma frase de Auditoría, sin repetir el sujeto, y quién lo hizo debajo.
    expect(within(changes).getByText('Abrió el portón a mano')).toBeInTheDocument()
    expect(within(changes).getByText('Carla Rojas · Conserje')).toBeInTheDocument()
    expect(
      within(changes).getByText((_, element) => element?.tagName === 'P' && element.textContent === 'Creó la cámara Pasillo 3'),
    ).toBeInTheDocument()
    expect(within(changes).getByText('Pedro Soto · Administrador')).toBeInTheDocument()
    // Sin persona: el sistema.
    expect(within(changes).getByText('El sistema')).toBeInTheDocument()
    expect(within(changes).getAllByRole('listitem')).toHaveLength(3)
    // La fecha de días anteriores ("5 dic 18:23") no se parte en dos líneas.
    for (const stamp of changes.querySelectorAll('time')) expect(stamp.className).toContain('whitespace-nowrap')
    expect(within(changes).getByRole('link', { name: /Ver auditoría/ })).toHaveAttribute('href', '/settings/audit')
  })

  it('sin audit.read no hay "Últimos cambios", aunque el servidor la mande', async () => {
    signIn(ADMIN_PERMISSIONS.filter((permission) => permission !== 'audit.read'))
    apiMock.get.mockResolvedValue({ data: makeAdminHome({ changes: { ok: true, data: makeChanges() } }) })
    await renderLoaded()

    await screen.findByRole('region', { name: 'Hoy' })
    expect(screen.queryByRole('region', { name: 'Últimos cambios' })).not.toBeInTheDocument()
  })

  it('con audit.read pero sin la sección del servidor, tampoco', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    await screen.findByRole('region', { name: 'Hoy' })
    expect(screen.queryByRole('region', { name: 'Últimos cambios' })).not.toBeInTheDocument()
  })

  it('"Tu casa" aparece solo si el servidor mandó la familia de quien administra', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome({ household: { ok: true, data: makeHousehold() } }) })
    await renderLoaded()

    const house = await screen.findByRole('region', { name: 'Tu casa' })
    expect(within(house).getByText('Casa 22')).toBeInTheDocument()
    expect(within(house).getByText('4 personas · tú la administras')).toBeInTheDocument()
  })

  it('"Tu casa" muestra los vehículos de la familia con las mismas filas que el residente', async () => {
    apiMock.get.mockResolvedValue({
      data: makeAdminHome({
        household: { ok: true, data: makeHousehold() },
        householdVehicles: { ok: true, data: makeHouseholdVehicles() },
      }),
    })
    await renderLoaded()

    const house = screen.getByRole('region', { name: 'Tu casa' })
    expect(within(house).getByText('Toyota Yaris')).toBeInTheDocument()
    expect(within(house).getByText(/y no ha vuelto$/)).toBeInTheDocument()
  })

  it('si fallan solo los vehículos de "Tu casa", la casa sigue y el error va dentro con Reintentar', async () => {
    const user = userEvent.setup()
    apiMock.get.mockResolvedValue({
      data: makeAdminHome({ household: { ok: true, data: makeHousehold() }, householdVehicles: { ok: false } }),
    })
    await renderLoaded()

    const house = screen.getByRole('region', { name: 'Tu casa' })
    expect(within(house).getByText('Casa 22')).toBeInTheDocument()
    expect(within(house).getByRole('alert')).toHaveTextContent('No pudimos cargar esta parte')
    const adminCalls = () => apiMock.get.mock.calls.filter(([url]) => url === '/home/admin').length
    expect(adminCalls()).toBe(1)
    await user.click(within(house).getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(adminCalls()).toBe(2))
  })

  it('"Tu casa" dice "Casa 7" (como Familias) cuando el identificador de la unidad es solo un número', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url === '/families/mine'
        ? Promise.resolve({ data: makeMyHousehold({ unit: { identifier: '7', type: 'Casa' } }) })
        : Promise.resolve({ data: makeAdminHome({ household: { ok: true, data: makeHousehold({ unit: '7' }) } }) }),
    )
    await renderLoaded()

    const house = await screen.findByRole('region', { name: 'Tu casa' })
    await waitFor(() => expect(within(house).getByText('Casa 7')).toBeInTheDocument())
    expect(within(house).queryByText('7')).not.toBeInTheDocument()
  })

  it('sin familia no hay "Tu casa"', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    await screen.findByRole('region', { name: 'Hoy' })
    expect(screen.queryByRole('region', { name: 'Tu casa' })).not.toBeInTheDocument()
  })

  it('Escanear código y Nueva visita aparecen según el permiso real', async () => {
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    const { unmount } = await renderLoaded()
    expect(await screen.findByRole('link', { name: 'Escanear código' })).toHaveAttribute('href', '/qr-scanner')
    expect(screen.getByRole('link', { name: 'Nueva visita' })).toHaveAttribute('href', '/visits?new=1')
    unmount()

    signIn(ADMIN_PERMISSIONS.filter((permission) => !permission.startsWith('visits.validate') && permission !== 'visits.create'))
    await renderLoaded()
    await screen.findByRole('region', { name: 'Hoy' })
    expect(screen.queryByRole('link', { name: 'Escanear código' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Nueva visita' })).not.toBeInTheDocument()
  })

  it('los enlaces de las tarjetas solo existen si la persona puede abrir el destino', async () => {
    signIn(['admin.dashboard'], 'Rol propio')
    apiMock.get.mockResolvedValue({ data: makeAdminHome() })
    await renderLoaded()

    const today = await screen.findByRole('region', { name: 'Hoy' })
    expect(within(today).queryByRole('link')).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Estado del sistema' })).queryByRole('link')).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Tu condominio' })).queryByRole('link')).not.toBeInTheDocument()
    // Las filas de pendientes informan sin ofrecer una acción que terminaría en "sin permiso".
    const attention = screen.getByRole('region', { name: /Requiere tu atención/ })
    expect(within(attention).queryByRole('link', { name: /Responder|Revisar|Ver cuentas|Ver la cámara/ })).not.toBeInTheDocument()
    expect(within(attention).getByText('Un vehículo espera en el portón')).toBeInTheDocument()
  })

  it('mientras carga hay siluetas y ninguna cifra', () => {
    apiMock.get.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<DashboardView />)

    expect(screen.getByText('Cargando las cifras de hoy')).toBeInTheDocument()
    expect(screen.getByText('Cargando lo que requiere tu atención')).toBeInTheDocument()
    expect(screen.queryByText('Todo en orden')).not.toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('si toda la solicitud falla y no hay nada guardado, lo dice con Reintentar (no cifras en cero)', async () => {
    apiMock.get.mockRejectedValue(new Error('Network Error'))
    renderWithProviders(<DashboardView />)

    expect(await screen.findByText('No pudimos cargar esta parte', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
    expect(screen.queryByText('Todo en orden')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Hoy' })).not.toBeInTheDocument()
  })

  it('sin conexión después de haber cargado: avisa la hora de lo que se ve y lo conserva', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeAdminHome({ generatedAt: isoAgo(0) }) })
    const { queryClient } = await renderLoaded()
    expect(screen.queryByText(/Sin conexión\. Lo que ves/)).not.toBeInTheDocument()

    apiMock.get.mockRejectedValue(new Error('Network Error'))
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['home'] })
    })

    expect(
      await screen.findByText(/Sin conexión\. Lo que ves es de las \d{2}:\d{2} y se actualizará solo/, {}, { timeout: 5000 }),
    ).toBeInTheDocument()
    // Lo último que llegó sigue a la vista.
    expect(screen.getByRole('region', { name: 'Hoy' })).toBeInTheDocument()
    expect(screen.getByText('Pasos por el acceso')).toBeInTheDocument()
  })
})

describe('DashboardView: invitación a registrar el rostro en "Tu casa"', () => {
  const FACE_PERMISSIONS = [...ADMIN_PERMISSIONS, 'biometrics.manage-own']

  function replyWithFace(face: unknown, { household = true }: { household?: boolean } = {}) {
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/biometrics/me') return face ? Promise.resolve({ data: face }) : Promise.reject(new Error('Network Error'))
      if (url === '/families/mine') return Promise.resolve({ data: makeMyHousehold() })
      return Promise.resolve({ data: makeAdminHome(household ? { household: { ok: true, data: makeHousehold() } } : {}) })
    })
  }
  const biometricCalls = () => apiMock.get.mock.calls.filter(([url]) => url === '/biometrics/me').length

  beforeEach(() => window.localStorage.clear())

  it('con familia, permiso y sin registro: la fila aparece con su enlace a Mi perfil', async () => {
    signIn(FACE_PERMISSIONS)
    replyWithFace(makeBiometricStateWire())
    await renderLoaded()

    const house = screen.getByRole('region', { name: 'Tu casa' })
    const row = await within(house).findByRole('group', { name: 'Reconocimiento en el acceso' })
    expect(within(row).getByRole('link', { name: 'Configurar: Reconocimiento en el acceso' })).toHaveAttribute('href', '/my-profile#reconocimiento')
    expect(within(row).getByRole('button', { name: 'Descartar: Reconocimiento en el acceso' })).toBeInTheDocument()
  })

  it('sin el permiso no aparece y no se consulta GET /biometrics/me', async () => {
    signIn()
    replyWithFace(makeBiometricStateWire())
    await renderLoaded()

    await screen.findByRole('region', { name: 'Tu casa' })
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
    expect(biometricCalls()).toBe(0)
  })

  it('con la función apagada o la cuenta no elegible no aparece', async () => {
    signIn(FACE_PERMISSIONS)
    replyWithFace(makeBiometricStateWire({ enabled: false }))
    const first = await renderLoaded()
    await waitFor(() => expect(biometricCalls()).toBe(1))
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
    first.unmount()

    replyWithFace(makeBiometricStateWire({ eligible: false, ineligibleReason: 'underage' }))
    await renderLoaded()
    await waitFor(() => expect(biometricCalls()).toBe(2))
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
  })

  it('ya registrado: no aparece', async () => {
    signIn(FACE_PERMISSIONS)
    replyWithFace(
      makeBiometricStateWire({
        consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '1.1', current: true },
        enrolled: true,
      }),
    )
    await renderLoaded()
    await waitFor(() => expect(biometricCalls()).toBe(1))
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
  })

  it('descartar la oculta y queda descartada con la misma clave que usa el panel del residente', async () => {
    const user = userEvent.setup()
    signIn(FACE_PERMISSIONS)
    replyWithFace(makeBiometricStateWire())
    const first = await renderLoaded()

    await user.click(await screen.findByRole('button', { name: 'Descartar: Reconocimiento en el acceso' }))
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem(dismissedReminderKey('admin-1', 'face'))).toBe('1')

    first.unmount()
    replyWithFace(makeBiometricStateWire())
    await renderLoaded()
    await waitFor(() => expect(biometricCalls()).toBe(2))
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
  })

  it('sin familia no hay "Tu casa", ni fila, ni consulta del estado', async () => {
    signIn(FACE_PERMISSIONS)
    replyWithFace(makeBiometricStateWire(), { household: false })
    await renderLoaded()

    await screen.findByRole('region', { name: 'Hoy' })
    expect(screen.queryByRole('region', { name: 'Tu casa' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
    expect(biometricCalls()).toBe(0)
  })
})
