import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { listResponse, newTestClient, notificationsApi, serveNotifications } from '@/components/notifications/panelTestSupport'
import { responseDialog, useOpenResponseId } from '@/components/notifications/responseDialogStore'
import { makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { NotificationItem } from '@/types/notifications'
import { NotificationsView } from './NotificationsView'

vi.mock('@/api/NotificationsAPI', async () => (await import('@/components/notifications/panelTestSupport')).notificationsApi)
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1', name: 'Ana Soto' } }) }))

const media = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.desktop, DESKTOP_MEDIA_QUERY: '', useMediaQuery: () => media.desktop }))
vi.mock('@/hooks/useMatchedHeight', () => ({ useMatchedHeight: () => ({ ref: () => undefined, maxHeight: undefined }) }))

vi.mock('@/services/WebSocketService', () => ({
  webSocketService: { onStatusChange: () => () => undefined, getStatus: () => 'connected' },
}))
vi.mock('@/api/PendingDetectionsAPI', () => ({ respondToPendingDetection: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(() => Promise.resolve({ data: { active: true } })) } }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('@/hooks/useGateSafetyStatus', () => ({ useGateSafetyStatus: () => 'clear' }))
vi.mock('@/components/media/AuthenticatedImage', () => ({ AuthenticatedImage: () => <img alt="Imagen del vehículo en el portón" /> }))

function Probe() {
  const { pathname, search } = useLocation()
  const openId = useOpenResponseId()
  return (
    <>
      <p data-testid="url">{pathname + search}</p>
      <p data-testid="dialog">{openId ?? 'none'}</p>
    </>
  )
}

function renderView(route = '/notifications') {
  const queryClient = newTestClient()
  const user = userEvent.setup()
  const utils = renderWithProviders(
    <>
      <NotificationsView />
      <Probe />
    </>,
    { route, queryClient },
  )
  return { ...utils, user }
}

function serveDetail(items: NotificationItem[], alsoReceived = { count: 2, people: null as null | Array<{ id: string; name: string }> }) {
  notificationsApi.getNotification.mockImplementation((id: string) => {
    const found = items.find((item) => item.id === id)
    return found ? Promise.resolve({ ...found, alsoReceivedBy: alsoReceived }) : Promise.reject(new ApiError('Ese aviso ya no existe o no es tuyo.', 404))
  })
}

const url = () => screen.getByTestId('url').textContent

const ARRIVED = makeNotification({
  id: 'arrived',
  title: 'Llegó la visita de Ana',
  message: 'Entró a pie con su código QR en el kiosco.',
  data: { channel: 'kiosk', usedCount: 1, maxUses: 1 },
})
const GATE = makeNotification({
  id: 'gate',
  eventKey: 'gate.manual-open',
  topic: 'vehicles-gate',
  title: 'Se abrió el portón a mano',
  message: 'Lo abrió Carla Rojas desde la web.',
  read: true,
  targetPath: '/settings/audit',
})
const CAMERA = makeNotification({ id: 'camera', eventKey: 'camera.down', topic: 'security', title: 'Lector de patentes detenido', targetPath: '/cameras' })

beforeEach(() => {
  vi.clearAllMocks()
  media.desktop = true
  responseDialog.reset()
  serveNotifications([ARRIVED, GATE, CAMERA], { unread: 2, pendingResponses: 0 })
  serveDetail([ARRIVED, GATE, CAMERA])
})

describe('NotificationsView: lista y filtros', () => {
  it('muestra el título, la búsqueda, los filtros con contadores, los temas y la lista por día', async () => {
    renderView()
    expect(screen.getByRole('heading', { name: 'Avisos', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Buscar en los avisos' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Llegó la visita de Ana/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /^Hoy, / })).toBeInTheDocument()
    const topics = screen.getByRole('group', { name: 'Filtrar por tema' })
    expect(within(topics).getAllByRole('button').map((b) => b.textContent)).toEqual(['Visitas', 'Vehículos y portón', 'Seguridad', 'Cuenta', 'Sistema'])
    expect(screen.getByRole('link', { name: 'Qué me avisan' })).toHaveAttribute('href', '/profile/notifications')
    expect(screen.getByText(/Los avisos se guardan 90 días/)).toBeInTheDocument()
  })

  it('solo ofrece los temas que la persona puede recibir', async () => {
    notificationsApi.getAvailableTopics.mockResolvedValue(['visits', 'account'])
    renderView()
    await waitFor(() => {
      const topics = screen.getByRole('group', { name: 'Filtrar por tema' })
      expect(within(topics).getAllByRole('button').map((b) => b.textContent)).toEqual(['Visitas', 'Cuenta'])
    })
  })

  it('el filtro y el tema viven en la URL y llegan al servidor', async () => {
    const { user } = renderView()
    await screen.findByRole('button', { name: /Llegó la visita de Ana/ })

    await user.click(screen.getByRole('button', { name: /^Sin leer:?\d+$/ }))
    await waitFor(() => expect(url()).toBe('/notifications?filter=unread'))
    expect(notificationsApi.listNotifications).toHaveBeenCalledWith(expect.objectContaining({ unread: true }))

    await user.click(screen.getByRole('button', { name: 'Seguridad' }))
    await waitFor(() => expect(url()).toBe('/notifications?filter=unread&topic=security'))
    expect(screen.getByRole('button', { name: 'Seguridad' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Seguridad' }))
    await waitFor(() => expect(url()).toBe('/notifications?filter=unread'))

    await user.click(screen.getByRole('button', { name: 'Todos' }))
    await waitFor(() => expect(url()).toBe('/notifications'))
  })

  it('una URL con estado lo refleja desde el primer momento', async () => {
    renderView('/notifications?filter=unread&topic=visits&q=ana')
    expect(screen.getByRole('searchbox')).toHaveValue('ana')
    expect(screen.getByRole('button', { name: 'Visitas' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^Sin leer:?\d+$/ })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(notificationsApi.listNotifications).toHaveBeenCalledWith(expect.objectContaining({ unread: true, topic: 'visits', q: 'ana' })),
    )
  })

  it('la búsqueda se escribe y llega a la URL y al servidor sin teclear en cada letra', async () => {
    const { user } = renderView()
    await screen.findByRole('button', { name: /Llegó la visita de Ana/ })
    notificationsApi.listNotifications.mockClear()

    await user.type(screen.getByRole('searchbox'), 'portón')

    await waitFor(() => expect(url()).toBe(`/notifications?q=${encodeURIComponent('portón')}`))
    await waitFor(() => expect(notificationsApi.listNotifications).toHaveBeenCalledWith(expect.objectContaining({ q: 'portón' })))
    // Una sola consulta con el texto completo, no una por letra.
    expect(notificationsApi.listNotifications.mock.calls.filter(([params]) => params.q && params.q !== 'portón')).toHaveLength(0)
  })

  it('sin resultados con filtros ofrece quitarlos y limpia el campo de búsqueda', async () => {
    const { user } = renderView('/notifications?q=zzz')
    expect(await screen.findByText('No hay avisos con este filtro')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Quitar filtros' }))

    await waitFor(() => expect(url()).toBe('/notifications'))
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(await screen.findByRole('button', { name: /Llegó la visita de Ana/ })).toBeInTheDocument()
  })

  it('"Por responder" muestra solo las tarjetas pendientes', async () => {
    serveNotifications([makeVehiclePending(), ARRIVED], { unread: 1, pendingResponses: 1 })
    renderView('/notifications?filter=needs-response')
    expect(await screen.findByRole('region', { name: 'Esperan tu respuesta' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Llegó la visita de Ana/ })).not.toBeInTheDocument()
  })

  it('con tarjetas pendientes, "Esperan tu respuesta" va sobre la lista y no se repite en ella', async () => {
    serveNotifications([makeVehiclePending(), ARRIVED], { unread: 1, pendingResponses: 1 })
    renderView()
    expect(await screen.findByRole('region', { name: 'Esperan tu respuesta' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Llegó la visita de Ana/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Vehículo esperando respuesta/ })).not.toBeInTheDocument()
  })

  it('"Ver más" pide la siguiente página por cursor y cuenta lo mostrado', async () => {
    notificationsApi.listNotifications.mockImplementation((params: { cursor?: string | null; needsResponse?: boolean }) => {
      if (params.needsResponse) return Promise.resolve(listResponse([]))
      return Promise.resolve(
        params.cursor === 'c1'
          ? listResponse([GATE], { total: 2 })
          : listResponse([ARRIVED], { total: 2, hasMore: true, nextCursor: 'c1' }),
      )
    })
    const { user } = renderView()
    expect(await screen.findByText('Mostrando 1 de 2 avisos. Los avisos se guardan 90 días.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ver más' }))

    expect(await screen.findByRole('button', { name: /Se abrió el portón a mano/ })).toBeInTheDocument()
    expect(notificationsApi.listNotifications).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'c1' }))
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })

  it('estados: cargando, vacío y error con reintento', async () => {
    notificationsApi.listNotifications.mockReturnValue(new Promise(() => undefined))
    const first = renderView()
    expect(screen.getByText('Cargando avisos')).toBeInTheDocument()
    expect(screen.queryByText('Estás al día.')).not.toBeInTheDocument()
    first.unmount()

    serveNotifications([], { unread: 0, pendingResponses: 0 })
    const second = renderView()
    expect(await screen.findByText('Estás al día.')).toBeInTheDocument()
    second.unmount()

    serveNotifications([], { unread: 0, pendingResponses: 0 })
    notificationsApi.listNotifications.mockRejectedValue(new Error('500'))
    const third = renderView()
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar tus avisos')
    serveNotifications([ARRIVED], { unread: 1, pendingResponses: 0 })
    await third.user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('button', { name: /Llegó la visita de Ana/ })).toBeInTheDocument()
  })
})

describe('NotificationsView: detalle', () => {
  it('al tocar un aviso lo marca leído, lo abre en la URL y cuenta quién más lo recibió', async () => {
    notificationsApi.markNotificationsAsRead.mockResolvedValue(1)
    const { user } = renderView()

    await user.click(await screen.findByRole('button', { name: /Llegó la visita de Ana/ }))

    await waitFor(() => expect(url()).toBe('/notifications?item=arrived'))
    expect(notificationsApi.markNotificationsAsRead).toHaveBeenCalledWith(['arrived'])
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    expect(within(detail).getByRole('heading', { name: 'Llegó la visita de Ana' })).toBeInTheDocument()
    expect(within(detail).getByText('Qué pasó')).toBeInTheDocument()
    expect(within(detail).getByText('Entró a pie con su código QR en el kiosco.')).toBeInTheDocument()
    expect(within(detail).getByText('Con su código QR en el kiosco')).toBeInTheDocument()
    expect(within(detail).getByText('1 de 1')).toBeInTheDocument()
    expect(await within(detail).findByText('También lo recibieron 2 personas.')).toBeInTheDocument()
    expect(within(detail).getByRole('link', { name: 'Abrir la visita' })).toHaveAttribute('href', '/visits?visit=v-1')
    expect(within(detail).getByRole('link', { name: /Cambiar qué me avisan de Visitas/ })).toHaveAttribute('href', '/profile/notifications')
  })

  it('un aviso ya leído no se vuelve a marcar', async () => {
    const { user } = renderView()
    await user.click(await screen.findByRole('button', { name: /Se abrió el portón a mano/ }))
    await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    expect(notificationsApi.markNotificationsAsRead).not.toHaveBeenCalled()
  })

  it('quien tiene permiso de administración ve los nombres', async () => {
    serveDetail([ARRIVED, GATE, CAMERA], { count: 2, people: [{ id: 'u1', name: 'Camila Díaz' }, { id: 'u2', name: 'Luis Muñoz' }] })
    const { user } = renderView()
    await user.click(await screen.findByRole('button', { name: /Se abrió el portón a mano/ }))
    expect(await screen.findByText('Camila Díaz, Luis Muñoz')).toBeInTheDocument()
  })

  it('cerrar el detalle quita el aviso de la URL', async () => {
    const { user } = renderView('/notifications?item=gate')
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    await user.click(within(detail).getByRole('button', { name: 'Cerrar detalle' }))
    await waitFor(() => expect(url()).toBe('/notifications'))
  })

  it('"Eliminar aviso" lo saca de la lista y deja "Deshacer", que lo restaura', async () => {
    notificationsApi.deleteNotification.mockResolvedValue(undefined)
    notificationsApi.restoreNotification.mockResolvedValue(null)
    const { user } = renderView('/notifications?item=gate')
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })

    await user.click(within(detail).getByRole('button', { name: 'Eliminar aviso' }))

    await waitFor(() => expect(notificationsApi.deleteNotification).toHaveBeenCalledWith('gate'))
    await waitFor(() => expect(url()).toBe('/notifications'))
    expect(await screen.findByText('Aviso eliminado')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Se abrió el portón a mano/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))

    await waitFor(() => expect(notificationsApi.restoreNotification).toHaveBeenCalledWith('gate'))
  })

  it('si no se pudo eliminar, lo dice', async () => {
    notificationsApi.deleteNotification.mockRejectedValue(new Error('500'))
    const { user } = renderView('/notifications?item=gate')
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    await user.click(within(detail).getByRole('button', { name: 'Eliminar aviso' }))
    expect(await screen.findByText('No pudimos eliminar el aviso.')).toBeInTheDocument()
  })

  it('si no se puede deshacer, lo dice', async () => {
    notificationsApi.deleteNotification.mockResolvedValue(undefined)
    notificationsApi.restoreNotification.mockRejectedValue(new Error('400'))
    const { user } = renderView('/notifications?item=gate')
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    await user.click(within(detail).getByRole('button', { name: 'Eliminar aviso' }))
    await user.click(await screen.findByRole('button', { name: 'Deshacer' }))
    expect(await screen.findByText('No pudimos deshacer la eliminación.')).toBeInTheDocument()
  })

  it('un aviso inexistente (?item=) lo dice y deja volver', async () => {
    const { user } = renderView('/notifications?item=no-existe')
    expect(await screen.findByRole('alert')).toHaveTextContent('No encontramos ese aviso')
    await user.click(screen.getByRole('button', { name: 'Ver todos los avisos' }))
    await waitFor(() => expect(url()).toBe('/notifications'))
  })

  it('un enlace ?item= a un aviso que sigue pidiendo respuesta abre directamente la hoja para responder', async () => {
    const pending = makeVehiclePending()
    serveNotifications([pending], { unread: 1, pendingResponses: 1 })
    serveDetail([pending])
    renderView('/notifications?item=vehicle-1')
    await waitFor(() => expect(screen.getByTestId('dialog')).toHaveTextContent('vehicle-1'))
  })

  it('un enlace ?item= a un aviso que ya se resolvió abre solo el detalle, con lo que pasó', async () => {
    const resolved = makeVehiclePending({ status: 'resolved', resolution: 'approved', resolvedBy: { id: 'u-2', name: 'Pedro Soto' }, resolvedAt: new Date().toISOString() })
    serveNotifications([resolved], { unread: 0, pendingResponses: 0 })
    serveDetail([resolved])
    renderView('/notifications?item=vehicle-1')
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    expect(await within(detail).findByText(/Pedro Soto lo dejó entrar/)).toBeInTheDocument()
    expect(screen.getByTestId('dialog')).toHaveTextContent('none')
    expect(within(detail).getByRole('button', { name: 'Eliminar aviso' })).toBeInTheDocument()
  })

  it('un aviso que todavía espera respuesta no se puede eliminar desde el detalle', async () => {
    const pending = makeVehiclePending()
    serveNotifications([pending], { unread: 1, pendingResponses: 1 })
    serveDetail([pending])
    renderView('/notifications?item=vehicle-1')
    const detail = await screen.findByRole('complementary', { name: 'Detalle del aviso' })
    expect(within(detail).queryByRole('button', { name: 'Eliminar aviso' })).not.toBeInTheDocument()
    expect(within(detail).getByRole('article', { name: 'Vehículo esperando en el portón' })).toBeInTheDocument()
  })
})

describe('NotificationsView: acciones en bloque', () => {
  it('"Marcar todo como leído" dice cuántos y se desactiva sin sin-leer', async () => {
    notificationsApi.markAllNotificationsAsRead.mockResolvedValue(2)
    const { user } = renderView()
    await screen.findByRole('button', { name: /Llegó la visita de Ana/ })
    notificationsApi.getNotificationSummary.mockResolvedValue({ unread: 0, pendingResponses: 0 })

    await user.click(screen.getByRole('button', { name: 'Marcar todo como leído' }))

    expect(await screen.findByText('Marcaste 2 avisos como leídos')).toBeInTheDocument()
  })

  it('"Eliminar todos" pide confirmación, avisa que lo que espera respuesta no se elimina y se puede cancelar', async () => {
    notificationsApi.deleteAllNotifications.mockResolvedValue(3)
    const { user } = renderView()
    await screen.findByRole('button', { name: /Llegó la visita de Ana/ })

    await user.click(screen.getByRole('button', { name: 'Eliminar todos' }))
    const confirm = await screen.findByRole('dialog', { name: '¿Eliminar todos los avisos?' })
    expect(confirm).toHaveTextContent('Los que esperan una respuesta no se eliminan.')

    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(notificationsApi.deleteAllNotifications).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Eliminar todos' }))
    serveNotifications([], { unread: 0, pendingResponses: 0 })
    await user.click(await screen.findByRole('button', { name: 'Eliminar todo' }))

    await waitFor(() => expect(notificationsApi.deleteAllNotifications).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Eliminaste 3 avisos')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Llegó la visita de Ana/ })).not.toBeInTheDocument()
  })
})

describe('NotificationsView: celular', () => {
  beforeEach(() => {
    media.desktop = false
  })

  it('el detalle es una página completa con "Volver", que cierra y vuelve a la lista', async () => {
    const { user } = renderView()
    await user.click(await screen.findByRole('button', { name: /Llegó la visita de Ana/ }))

    const page = await screen.findByRole('dialog', { name: 'Detalle del aviso' })
    expect(within(page).getByRole('heading', { name: 'Llegó la visita de Ana' })).toBeInTheDocument()
    expect(within(page).getByRole('link', { name: 'Abrir la visita' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: 'Eliminar aviso' })).toBeInTheDocument()

    await user.click(within(page).getByRole('button', { name: 'Volver' }))

    await waitFor(() => expect(url()).toBe('/notifications'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Detalle del aviso' })).not.toBeInTheDocument())
  })
})
