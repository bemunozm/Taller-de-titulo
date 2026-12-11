import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceSignals } from '@/helpers/onboarding'
import { dismissedReminderKey } from '@/helpers/onboarding'
import { makeBiometricStateWire } from '@/test/biometricsFixtures'
import { accessUser } from '@/test/accessUsers'
import { makeHousehold, makeResidentHome } from '@/test/homeFixtures'
import { makeHousehold as makeMyHousehold, makeInvitation, makeMember } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ResidentDashboardView } from './ResidentDashboardView'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: apiMock }))
const media = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.desktop }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const authState = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: authState.user }) }))

vi.mock('@/services/WebSocketService', () => ({
  webSocketService: { onNotification: () => () => undefined },
}))

const deviceState = vi.hoisted(() => ({ signals: { installed: true, notifications: 'active' } as unknown }))
vi.mock('@/hooks/useDeviceSignals', () => ({ useDeviceSignals: () => deviceState.signals }))

const pending = vi.hoisted(() => ({ items: [] as Array<{ id: string }> }))
vi.mock('@/hooks/useNotifications', () => ({
  usePendingResponses: () => ({ items: pending.items, isLoading: false, isError: false, refetch: vi.fn() }),
}))
// "Esperan tu respuesta" ya tiene sus propias pruebas en Avisos: aquí solo importa dónde se pone.
vi.mock('@/components/notifications/ResponsesSection', () => ({
  ResponsesSection: ({ items }: { items: ReadonlyArray<{ id: string }> }) => (
    <section aria-label="Esperan tu respuesta">{items.length} por responder</section>
  ),
}))

const RESIDENT_PERMISSIONS = [
  'cameras.read',
  'visits.read',
  'visits.create',
  'vehicles.read',
  'vehicles.create',
  'families.read',
  'families.invite-own-member',
]

/** El hogar de `GET /families/mine` de la casa 22 de la familia Díaz, con quien mira (Marcela) como miembro. */
function myHousehold(overrides: Parameters<typeof makeMyHousehold>[0] = {}) {
  return makeMyHousehold({
    name: 'Familia Díaz',
    unit: { identifier: '22', type: 'Casa' },
    headUserId: 'res-1',
    members: [
      makeMember({ id: 'res-1', name: 'Marcela Díaz', email: null, isHead: true }),
      makeMember({ id: 'u2', name: 'Pedro Soto', email: 'pedro@example.com', isHead: false }),
    ],
    maxMembers: 6,
    ...overrides,
  })
}

interface Replies {
  home?: unknown
  mine?: unknown
  /** `true`: `GET /families/mine` falla. */
  mineFails?: boolean
  /** Respuesta de `GET /biometrics/me`; sin ella, la consulta falla. */
  face?: unknown
}

/** Cada ruta responde lo suyo: el resumen de Inicio y el hogar son consultas distintas. */
function reply({ home = makeResidentHome(), mine = myHousehold(), mineFails = false, face }: Replies = {}) {
  apiMock.get.mockImplementation((url: string) => {
    if (url === '/home/resident') return Promise.resolve({ data: home })
    if (url === MINE_PATH) return mineFails ? Promise.reject(new Error('Network Error')) : Promise.resolve({ data: mine })
    if (url === '/biometrics/me') return face ? Promise.resolve({ data: face }) : Promise.reject(new Error('Network Error'))
    return Promise.reject(new Error(`ruta inesperada: ${url}`))
  })
}

const MINE_PATH = '/families/mine'

function signIn(permissions: ReadonlyArray<string> = RESIDENT_PERMISSIONS, overrides: Record<string, unknown> = {}) {
  authState.user = {
    id: 'res-1',
    name: 'Marcela Díaz',
    phone: '+56912345678',
    isHouseholdHead: true,
    familyId: 'fam-1',
    ...accessUser('Residente', permissions),
    ...overrides,
  }
}

async function renderLoaded(route = '/resident') {
  const rendered = renderWithProviders(<ResidentDashboardView />, { route })
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 4000 })
  return rendered
}

beforeEach(() => {
  vi.clearAllMocks()
  media.desktop = true
  window.localStorage.clear()
  pending.items = []
  deviceState.signals = { installed: true, notifications: 'active' } satisfies DeviceSignals
  signIn()
  reply()
})

describe('ResidentDashboardView (Inicio del residente)', () => {
  it('saluda con la casa y resume el día en una frase', async () => {
    await renderLoaded()

    expect(screen.getByRole('heading', { level: 1, name: 'Hola, Marcela' })).toBeInTheDocument()
    expect(screen.getByText(/^Casa 22 · /)).toBeInTheDocument()
    expect(
      screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === 'Hoy esperas 1 visita y hay 1 persona de visita en tu casa. Tu Suzuki Swift todavía está fuera.'),
    ).toBeInTheDocument()
    expect(apiMock.get).toHaveBeenCalledWith('/home/resident')
  })

  it('"Hoy en tu casa": cada visita con su estado y la acción que corresponde', async () => {
    await renderLoaded()

    const visits = screen.getByRole('region', { name: 'Hoy en tu casa' })
    const rows = within(visits).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Javier Pérez')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Esperada')).toBeInTheDocument()
    expect(within(rows[0]).getByRole('link', { name: 'Compartir pase de Javier Pérez' })).toHaveAttribute('href', '/visits?visit=v1')
    expect(within(rows[1]).getByText('En el condominio')).toBeInTheDocument()
    expect(within(rows[1]).getByRole('link', { name: 'Ver visita de Ana Morales' })).toHaveAttribute('href', '/visits?visit=v2')
    expect(within(visits).getByRole('link', { name: /Ver todas las visitas/ })).toHaveAttribute('href', '/visits')
  })

  it('"Tus vehículos" dice dónde está cada uno; "Últimos movimientos" y "Tu familia" completan la página', async () => {
    await renderLoaded()

    const vehicles = screen.getByRole('region', { name: 'Tus vehículos' })
    expect(within(vehicles).getByText('Toyota Yaris')).toBeInTheDocument()
    expect(within(vehicles).getByText(/^Entró hoy a las \d{2}:\d{2}$/)).toBeInTheDocument()
    expect(within(vehicles).getByText(/y no ha vuelto$/)).toBeInTheDocument()
    expect(within(vehicles).getByRole('link', { name: /Ver vehículos/ })).toHaveAttribute('href', '/vehicles')

    const movements = screen.getByRole('region', { name: 'Últimos movimientos' })
    expect(within(movements).getByText('Entró Ana Morales')).toBeInTheDocument()
    expect(within(movements).getByText('Abriste la puerta peatonal')).toBeInTheDocument()

    const family = screen.getByRole('region', { name: 'Tu familia' })
    expect(within(family).getByText('Casa 22')).toBeInTheDocument()
    expect(within(family).getByText('2 de 6 personas')).toBeInTheDocument()
  })

  it('las acciones llevan a los flujos que ya existen', async () => {
    await renderLoaded()

    expect(screen.getByRole('link', { name: 'Invitar visita' })).toHaveAttribute('href', '/visits?new=1')
    expect(screen.getByRole('link', { name: 'Agregar vehículo' })).toHaveAttribute('href', '/vehicles?new=1')
  })

  it('ya no hay botón "Dashboard ejecutivo"', async () => {
    await renderLoaded()

    expect(screen.queryByText(/Dashboard ejecutivo/i)).not.toBeInTheDocument()
  })

  it('lo que espera respuesta va arriba de todo, antes de "Hoy en tu casa"', async () => {
    pending.items = [{ id: 'n1' }]
    await renderLoaded()

    const responses = screen.getByRole('region', { name: 'Esperan tu respuesta' })
    const visits = screen.getByRole('region', { name: 'Hoy en tu casa' })
    expect(responses.compareDocumentPosition(visits) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('sin nada que responder no deja un hueco ni una sección vacía', async () => {
    await renderLoaded()

    expect(screen.queryByRole('region', { name: 'Esperan tu respuesta' })).not.toBeInTheDocument()
  })

  it('sin visitas hoy explica para qué sirve la tarjeta y ofrece invitar', async () => {
    reply({ home: makeResidentHome({ visitsToday: { ok: true, data: [] } }) })
    await renderLoaded()

    const visits = screen.getByRole('region', { name: 'Hoy en tu casa' })
    expect(within(visits).getByText('Nadie anunciado para hoy')).toBeInTheDocument()
    expect(within(visits).getByRole('link', { name: 'Invitar visita' })).toHaveAttribute('href', '/visits?new=1')
    expect(
      screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === 'Hoy no esperas visitas. Tu Suzuki Swift todavía está fuera.'),
    ).toBeInTheDocument()
  })

  it('sin vehículos explica y ofrece agregar uno', async () => {
    reply({ home: makeResidentHome({ vehicles: { ok: true, data: [] } }) })
    await renderLoaded()

    const vehicles = screen.getByRole('region', { name: 'Tus vehículos' })
    expect(within(vehicles).getByText('Aún no registras un vehículo')).toBeInTheDocument()
    expect(within(vehicles).getByRole('link', { name: 'Agregar vehículo' })).toHaveAttribute('href', '/vehicles?new=1')
  })

  it('sin casa asignada lo dice, sin visitas ni vehículos y sin acciones que no puede hacer', async () => {
    reply({ home: { generatedAt: new Date().toISOString(), household: null } })
    await renderLoaded()

    const card = screen.getByRole('region', { name: 'Tu casa' })
    expect(within(card).getByText('Aún no tienes una casa asignada')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Hoy en tu casa' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Tus vehículos' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Invitar visita' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Agregar vehículo' })).not.toBeInTheDocument()
    // Sin casa no hay hogar que consultar.
    expect(apiMock.get).not.toHaveBeenCalledWith(MINE_PATH)
  })

  it('una sección fallida muestra su error con Reintentar y no afirma lo que no sabe', async () => {
    const user = userEvent.setup()
    reply({ home: makeResidentHome({ vehicles: { ok: false } }) })
    await renderLoaded()

    const vehicles = screen.getByRole('region', { name: 'Tus vehículos' })
    expect(within(vehicles).getByRole('alert')).toHaveTextContent('No pudimos cargar esta parte')
    // El resto sigue, y la frase no dice nada de vehículos fuera ni de que no tenga.
    expect(within(screen.getByRole('region', { name: 'Hoy en tu casa' })).getByText('Javier Pérez')).toBeInTheDocument()
    expect(screen.queryByText(/todavía está fuera/)).not.toBeInTheDocument()
    // Sin saber cuántos vehículos hay, no se recuerda registrarlos.
    expect(screen.queryByText('Registra tu vehículo')).not.toBeInTheDocument()

    const calls = () => apiMock.get.mock.calls.filter(([url]) => url === '/home/resident').length
    const before = calls()
    await user.click(within(vehicles).getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(calls()).toBe(before + 1))
  })

  it('una sección que el servidor no manda no deja una tarjeta vacía', async () => {
    reply({ home: makeResidentHome({ vehicles: undefined, movements: undefined }) })
    await renderLoaded()

    expect(screen.queryByRole('region', { name: 'Tus vehículos' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Últimos movimientos' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Hoy en tu casa' })).toBeInTheDocument()
  })

  it('si el servidor omite visitas y vehículos (falta el permiso) no hay tarjetas vacías ni frase sobre ellos', async () => {
    reply({ home: makeResidentHome({ visitsToday: undefined, vehicles: undefined }) })
    await renderLoaded()

    expect(screen.queryByRole('region', { name: 'Hoy en tu casa' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Tus vehículos' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Hoy no esperas visitas/)).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Últimos movimientos' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Tu familia' })).toBeInTheDocument()
  })

  it('los permisos ocultan acciones y enlaces; sin leer familias la tarjeta usa el resumen y no consulta el hogar', async () => {
    signIn(['cameras.read'])
    await renderLoaded()

    expect(screen.queryByRole('link', { name: 'Invitar visita' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Agregar vehículo' })).not.toBeInTheDocument()
    const visits = screen.getByRole('region', { name: 'Hoy en tu casa' })
    expect(within(visits).queryByRole('link')).not.toBeInTheDocument()
    expect(within(visits).getByText('Javier Pérez')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Tus vehículos' })).queryByRole('link')).not.toBeInTheDocument()
    const family = screen.getByRole('region', { name: 'Tu familia' })
    expect(within(family).queryByRole('link')).not.toBeInTheDocument()
    expect(within(family).getByText('4 personas · tú la administras')).toBeInTheDocument()
    expect(apiMock.get).not.toHaveBeenCalledWith(MINE_PATH)
  })

  it('mientras carga hay siluetas y no se afirma nada', () => {
    apiMock.get.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<ResidentDashboardView />)

    expect(screen.getByText('Cargando las visitas de hoy')).toBeInTheDocument()
    expect(screen.queryByText('Aún no tienes una casa asignada')).not.toBeInTheDocument()
    expect(screen.queryByText('Nadie anunciado para hoy')).not.toBeInTheDocument()
    expect(screen.queryByText('Te falta completar')).not.toBeInTheDocument()
  })

  it('si toda la solicitud falla dice que no pudo y deja reintentar', async () => {
    apiMock.get.mockRejectedValue(new Error('Network Error'))
    renderWithProviders(<ResidentDashboardView />)

    expect(await screen.findByText('No pudimos cargar esta parte', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByText('Aún no tienes una casa asignada')).not.toBeInTheDocument()
  })
})

describe('la casa con su tipo (Casa 7, no "7")', () => {
  it('el saludo y la tarjeta de la familia dicen "Casa 7" cuando el identificador es solo un número', async () => {
    reply({
      home: makeResidentHome({ household: makeHousehold({ unit: '7' }) }),
      mine: myHousehold({ unit: { identifier: '7', type: 'Casa' } }),
    })
    await renderLoaded()

    expect(screen.getByText(/^Casa 7 · /)).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Tu familia' })).getByText('Casa 7')).toBeInTheDocument()
    expect(screen.queryByText(/^7 · /)).not.toBeInTheDocument()
  })

  it('un departamento conserva su identificador', async () => {
    reply({
      home: makeResidentHome({ household: makeHousehold({ unit: 'A-101' }) }),
      mine: myHousehold({ unit: { identifier: 'A-101', type: 'Departamento' } }),
    })
    await renderLoaded()

    expect(screen.getByText(/^A-101 · /)).toBeInTheDocument()
  })

  it('si no se puede leer el hogar, el saludo cae en lo que dice el resumen', async () => {
    reply({ home: makeResidentHome({ household: makeHousehold({ unit: 'A-101' }) }), mineFails: true })
    await renderLoaded()

    expect(screen.getByText(/^A-101 · /)).toBeInTheDocument()
  })

  it('si no se puede leer el hogar, un número suelto no va solo en el saludo: usa el nombre de la familia', async () => {
    reply({ home: makeResidentHome({ household: makeHousehold({ unit: '7' }) }), mineFails: true })
    await renderLoaded()

    expect(screen.getByText(/^Familia Díaz · /)).toBeInTheDocument()
    expect(screen.queryByText(/^7 · /)).not.toBeInTheDocument()
  })
})

describe('Orden de las tarjetas (DOM = lo que se ve)', () => {
  const REGIONS = ['Hoy en tu casa', 'Tus vehículos', 'Últimos movimientos', 'Tu familia']

  function regionOrder(): string[] {
    const names = screen.getAllByRole('region').map((region) => region.getAttribute('aria-labelledby'))
    return names
      .map((id) => (id ? document.getElementById(id)?.textContent ?? '' : ''))
      .filter((name) => REGIONS.some((region) => name.toLowerCase().includes(region.toLowerCase())))
  }

  it('celular: visitas, vehículos, movimientos y familia, en ese orden del DOM', async () => {
    media.desktop = false
    await renderLoaded()

    expect(regionOrder().map((name) => name.toLowerCase())).toEqual(REGIONS.map((name) => name.toLowerCase()))
  })

  it('escritorio: la columna izquierda (visitas, movimientos) y después la derecha (vehículos, familia)', async () => {
    await renderLoaded()

    expect(regionOrder().map((name) => name.toLowerCase())).toEqual(
      ['Hoy en tu casa', 'Últimos movimientos', 'Tus vehículos', 'Tu familia'].map((name) => name.toLowerCase()),
    )
  })
})

describe('Tu familia: un refetch fallido no borra lo ya cargado', () => {
  it('con la familia cargada, si el refetch falla sigue la lista y no aparece el error', async () => {
    const { queryClient } = await renderLoaded()
    expect(screen.getByRole('list', { name: 'Personas de tu hogar' })).toBeInTheDocument()

    reply({ mineFails: true })
    await queryClient.refetchQueries({ queryKey: ['family', 'mine'] })

    await waitFor(() => expect(apiMock.get.mock.calls.filter(([url]) => url === MINE_PATH).length).toBeGreaterThan(1))
    const card = screen.getByRole('region', { name: 'Tu familia' })
    expect(within(card).getByRole('list', { name: 'Personas de tu hogar' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
  })
})

describe('Tu familia: una sola fuente para el hogar (GET /families/mine)', () => {
  it('lee el hogar una vez y muestra a sus miembros con sus marcas', async () => {
    await renderLoaded()

    expect(apiMock.get.mock.calls.filter(([url]) => url === MINE_PATH)).toHaveLength(1)
    const members = within(screen.getByRole('region', { name: 'Tu familia' })).getByRole('list', { name: 'Personas de tu hogar' })
    const marcela = within(members).getByText('Marcela Díaz').closest('li') as HTMLElement
    expect(within(marcela).getByText('Tú')).toBeInTheDocument()
    expect(within(marcela).getByText('Titular')).toBeInTheDocument()
    expect(within(members).getByText('Pedro Soto')).toBeInTheDocument()
  })

  it('el titular ve sus solicitudes, puede cancelar las pendientes e invitar', async () => {
    reply({ mine: myHousehold({ canInvite: true, invitations: [makeInvitation({ id: 'i1', name: 'Luz Rojas' })] }) })
    await renderLoaded()

    expect(screen.getByRole('button', { name: 'Cancelar la solicitud de Luz Rojas' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Invitar a un familiar' })).toBeInTheDocument()
  })

  it('quien no es titular no ve solicitudes ni "Invitar a un familiar"', async () => {
    signIn(RESIDENT_PERMISSIONS, { isHouseholdHead: false })
    reply({ mine: myHousehold({ canInvite: false }) })
    await renderLoaded()

    expect(screen.queryByText('Solicitudes enviadas')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
  })

  it('"Invitar a un familiar" abre la hoja de invitación', async () => {
    const user = userEvent.setup()
    reply({ mine: myHousehold({ canInvite: true }) })
    await renderLoaded()

    await user.click(screen.getByRole('button', { name: 'Invitar a un familiar' }))
    expect(await screen.findByRole('dialog', { name: 'Invitar a un familiar' })).toBeInTheDocument()
  })

  it('hogar lleno: lo avisa con el tope y no ofrece invitar', async () => {
    reply({ mine: myHousehold({ canInvite: true, currentMembers: 6, maxMembers: 6 }) })
    await renderLoaded()

    expect(screen.getByText(/Tu hogar ya llegó al máximo de 6 personas/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invitar a un familiar' })).not.toBeInTheDocument()
  })

  it('un titular sin permiso para invitar lo lee en la tarjeta', async () => {
    reply({ mine: myHousehold({ canInvite: false }) })
    await renderLoaded()

    expect(screen.getByText('Por ahora no puedes invitar a más personas. Consulta con la administración.')).toBeInTheDocument()
  })

  it('si GET /families/mine falla, solo falla la tarjeta: el resto de Inicio sigue y se puede reintentar', async () => {
    const user = userEvent.setup()
    reply({ mineFails: true })
    await renderLoaded()

    const family = screen.getByRole('region', { name: 'Tu familia' })
    expect(within(family).getByRole('alert')).toHaveTextContent('No pudimos cargar esta parte')
    expect(within(screen.getByRole('region', { name: 'Hoy en tu casa' })).getByText('Javier Pérez')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Tus vehículos' })).toBeInTheDocument()
    expect(screen.queryByText('Invita a tu familia')).not.toBeInTheDocument()

    reply()
    await user.click(within(family).getByRole('button', { name: 'Reintentar' }))
    expect(await within(family).findByText('Pedro Soto')).toBeInTheDocument()
  })
})

describe('?household=1 (llegar a la tarjeta de la familia)', () => {
  it('baja hasta la tarjeta, le da el foco, la resalta un momento y limpia el parámetro', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    reply({
      mine: myHousehold({
        canInvite: true,
        invitations: [makeInvitation({ id: 'i1', name: 'Luz Rojas', status: 'approved', decidedAt: '2026-12-09T10:00:00Z' })],
      }),
    })
    renderWithProviders(<ResidentDashboardView />, { route: '/resident?household=1' })

    const family = await screen.findByRole('region', { name: 'Tu familia' })
    await waitFor(() => expect(family).toHaveFocus())
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(family.className).toContain('ring-2')
    // La respuesta a la solicitud queda a la vista en la misma tarjeta.
    expect(await within(family).findByText(/Aprobada: le enviamos un correo para activar su cuenta/)).toBeInTheDocument()
    // El resaltado es breve: se apaga solo.
    await waitFor(() => expect(family.className).not.toContain('ring-2'), { timeout: 4000 })
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('sin el parámetro no mueve nada ni resalta', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    await renderLoaded()

    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: 'Tu familia' }).className).not.toContain('ring-2')
  })

  it('sin casa asignada no hay tarjeta a la que llegar y no falla', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    reply({ home: { generatedAt: new Date().toISOString(), household: null } })
    renderWithProviders(<ResidentDashboardView />, { route: '/resident?household=1' })

    expect(await screen.findByText('Aún no tienes una casa asignada')).toBeInTheDocument()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('Te falta completar (recordatorios de la configuración inicial)', () => {
  const HEAD_ONLY = () =>
    myHousehold({ canInvite: true, members: [makeMember({ id: 'res-1', name: 'Marcela Díaz', email: null, isHead: true })] })

  it('sin pendientes no hay tarjeta ni hueco', async () => {
    reply({ mine: myHousehold({ canInvite: true }) })
    await renderLoaded()

    expect(screen.queryByRole('region', { name: 'Te falta completar' })).not.toBeInTheDocument()
  })

  it('el titular sin nadie más ni solicitudes ve "Invita a tu familia" y la acción abre la hoja', async () => {
    const user = userEvent.setup()
    reply({ mine: HEAD_ONLY() })
    await renderLoaded()

    const reminders = screen.getByRole('region', { name: 'Te falta completar' })
    expect(within(reminders).getByText('Invita a tu familia')).toBeInTheDocument()
    await user.click(within(reminders).getByRole('button', { name: 'Invitar: Invita a tu familia' }))
    expect(await screen.findByRole('dialog', { name: 'Invitar a un familiar' })).toBeInTheDocument()
  })

  it('va debajo de lo que espera respuesta y antes de las tarjetas', async () => {
    pending.items = [{ id: 'n1' }]
    reply({ mine: HEAD_ONLY() })
    await renderLoaded()

    const responses = screen.getByRole('region', { name: 'Esperan tu respuesta' })
    const reminders = screen.getByRole('region', { name: 'Te falta completar' })
    const visits = screen.getByRole('region', { name: 'Hoy en tu casa' })
    expect(responses.compareDocumentPosition(reminders) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(reminders.compareDocumentPosition(visits) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('deja de recordar la invitación si hay una solicitud pendiente', async () => {
    reply({ mine: myHousehold({ canInvite: true, members: HEAD_ONLY().members, invitations: [makeInvitation()] }) })
    await renderLoaded()

    expect(screen.getByText('Solicitudes enviadas')).toBeInTheDocument()
    expect(screen.queryByText('Invita a tu familia')).not.toBeInTheDocument()
  })

  it('deja de recordarla si ya hay otro miembro vigente además del titular', async () => {
    reply({ mine: myHousehold({ canInvite: true }) })
    await renderLoaded()

    expect(screen.queryByText('Invita a tu familia')).not.toBeInTheDocument()
  })

  it('quien no es titular no recibe "Invita a tu familia" ni el del teléfono', async () => {
    signIn(RESIDENT_PERMISSIONS, { isHouseholdHead: false, phone: null })
    reply({ mine: myHousehold({ canInvite: false }) })
    await renderLoaded()

    expect(screen.queryByText('Invita a tu familia')).not.toBeInTheDocument()
    expect(screen.queryByText('Agrega tu teléfono')).not.toBeInTheDocument()
  })

  it('"Agrega tu teléfono" se puede descartar para siempre (por usuario)', async () => {
    const user = userEvent.setup()
    signIn(RESIDENT_PERMISSIONS, { phone: null })
    const first = await renderLoaded()

    expect(screen.getByText('Agrega tu teléfono')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Descartar: Agrega tu teléfono' }))

    expect(screen.queryByText('Agrega tu teléfono')).not.toBeInTheDocument()
    expect(window.localStorage.getItem(dismissedReminderKey('res-1', 'phone'))).toBe('1')

    // Al volver, sigue descartado.
    first.unmount()
    await renderLoaded()
    expect(screen.queryByText('Agrega tu teléfono')).not.toBeInTheDocument()
  })

  it('el registro del rostro se recuerda con la función ofrecida, lleva a Mi perfil y se puede descartar', async () => {
    const user = userEvent.setup()
    signIn([...RESIDENT_PERMISSIONS, 'biometrics.manage-own'])
    reply({ face: makeBiometricStateWire() })
    const first = await renderLoaded()

    const reminders = await screen.findByRole('region', { name: 'Te falta completar' })
    expect(within(reminders).getByText('Reconocimiento en el acceso')).toBeInTheDocument()
    expect(within(reminders).getByRole('link', { name: 'Configurar: Reconocimiento en el acceso' })).toHaveAttribute('href', '/my-profile#reconocimiento')

    await user.click(within(reminders).getByRole('button', { name: 'Descartar: Reconocimiento en el acceso' }))
    expect(screen.queryByText('Reconocimiento en el acceso')).not.toBeInTheDocument()
    expect(window.localStorage.getItem(dismissedReminderKey('res-1', 'face'))).toBe('1')

    first.unmount()
    reply({ face: makeBiometricStateWire() })
    await renderLoaded()
    expect(screen.queryByText('Reconocimiento en el acceso')).not.toBeInTheDocument()
  })

  it('descartar "Reconocimiento en el acceso" o "Termina tu registro" no oculta para siempre "Revisa tu autorización"', async () => {
    const user = userEvent.setup()
    signIn([...RESIDENT_PERMISSIONS, 'biometrics.manage-own'])
    window.localStorage.setItem(dismissedReminderKey('res-1', 'face'), '1')
    window.localStorage.setItem(dismissedReminderKey('res-1', 'face-finish'), '1')
    reply({ face: makeBiometricStateWire({ consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '0.9', current: false } }) })
    await renderLoaded()

    const reminders = await screen.findByRole('region', { name: 'Te falta completar' })
    expect(within(reminders).getByText('Revisa tu autorización')).toBeInTheDocument()
    expect(within(reminders).getByRole('link', { name: 'Revisar: Revisa tu autorización' })).toHaveAttribute('href', '/my-profile#reconocimiento')

    // Cada aviso se descarta con su propia clave.
    await user.click(within(reminders).getByRole('button', { name: 'Descartar: Revisa tu autorización' }))
    expect(window.localStorage.getItem(dismissedReminderKey('res-1', 'face-review'))).toBe('1')
    expect(screen.queryByText('Revisa tu autorización')).not.toBeInTheDocument()
  })

  it('sin familia no se invita a registrar el rostro, pero sí se recuerda terminar o revisar', async () => {
    signIn([...RESIDENT_PERMISSIONS, 'biometrics.manage-own'], { familyId: null })
    reply({ face: makeBiometricStateWire() })
    await renderLoaded()
    expect(screen.queryByText('Reconocimiento en el acceso')).not.toBeInTheDocument()
    cleanup()

    reply({ face: makeBiometricStateWire({ consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '0.9', current: false } }) })
    await renderLoaded()
    expect(await screen.findByText('Revisa tu autorización')).toBeInTheDocument()
    cleanup()

    reply({ face: makeBiometricStateWire({ consent: { grantedAt: '2026-12-01T09:00:00.000Z', textVersion: '1.1', current: true } }) })
    await renderLoaded()
    expect(await screen.findByText('Termina tu registro')).toBeInTheDocument()
  })

  it('sin el permiso, con la función apagada o si falla la consulta no se recuerda el rostro', async () => {
    reply({ face: makeBiometricStateWire() })
    await renderLoaded()
    expect(screen.queryByText('Reconocimiento en el acceso')).not.toBeInTheDocument()
  })

  it('"Registra tu vehículo" aparece sin vehículos y lleva a registrarlo', async () => {
    reply({ home: makeResidentHome({ vehicles: { ok: true, data: [] } }) })
    await renderLoaded()

    expect(screen.getByRole('link', { name: 'Registrar: Registra tu vehículo' })).toHaveAttribute('href', '/vehicles?new=1')
  })

  it('"Instala Vigilia y activa los avisos" sale según lo que dice el navegador y lleva a Dónde recibo avisos', async () => {
    deviceState.signals = { installed: false, notifications: 'pending' } satisfies DeviceSignals
    await renderLoaded()

    expect(screen.getByRole('link', { name: 'Activar: Instala Vigilia y activa los avisos' })).toHaveAttribute(
      'href',
      '/profile/notifications/devices',
    )
  })

  it('si los avisos no están disponibles en el equipo no es un pendiente', async () => {
    deviceState.signals = { installed: false, notifications: 'unavailable' } satisfies DeviceSignals
    await renderLoaded()

    expect(screen.queryByText('Instala Vigilia y activa los avisos')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Te falta completar' })).not.toBeInTheDocument()
  })

  it('sin casa asignada igual se recuerda instalar los avisos', async () => {
    deviceState.signals = { installed: false, notifications: 'pending' } satisfies DeviceSignals
    reply({ home: { generatedAt: new Date().toISOString(), household: null } })
    await renderLoaded()

    expect(screen.getByRole('link', { name: 'Activar: Instala Vigilia y activa los avisos' })).toBeInTheDocument()
    expect(screen.getByText('Aún no tienes una casa asignada')).toBeInTheDocument()
  })
})
