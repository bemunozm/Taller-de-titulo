import { act, screen, waitFor, within } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { insertNewItem, notificationKeys } from '@/helpers/notificationsCache'
import { notificationsApi, newTestClient, serveNotifications } from '@/components/notifications/panelTestSupport'
import { responseDialog } from '@/components/notifications/responseDialogStore'
import { makeIntercomCall, makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { NotificationBell } from './NotificationBell'

vi.mock('@/api/NotificationsAPI', async () => (await import('@/components/notifications/panelTestSupport')).notificationsApi)
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1', name: 'Ana Soto' } }) }))

const media = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.desktop, DESKTOP_MEDIA_QUERY: '' }))

const socket = vi.hoisted(() => ({ status: 'connected' }))
vi.mock('@/services/WebSocketService', () => ({
  webSocketService: { onStatusChange: () => () => undefined, getStatus: () => socket.status },
}))

vi.mock('@/api/PendingDetectionsAPI', () => ({ respondToPendingDetection: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(() => Promise.resolve({ data: { active: true } })) } }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('@/hooks/useGateSafetyStatus', () => ({ useGateSafetyStatus: () => 'clear' }))
vi.mock('@/components/media/AuthenticatedImage', () => ({ AuthenticatedImage: () => <img alt="Imagen del vehículo en el portón" /> }))

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{pathname + search}</p>
}

function renderBell(queryClient = newTestClient()) {
  return renderWithProviders(
    <>
      <NotificationBell />
      <Where />
    </>,
    { route: '/cameras', queryClient },
  )
}

const bell = () => screen.getByRole('button', { name: /^Avisos\./ })

beforeEach(() => {
  vi.clearAllMocks()
  media.desktop = true
  socket.status = 'connected'
  responseDialog.reset()
  serveNotifications([], { unread: 0, pendingResponses: 0 })
})

describe('NotificationBell: insignia', () => {
  it('sin avisos sin leer no muestra insignia', async () => {
    renderBell()
    await waitFor(() => expect(notificationsApi.getNotificationSummary).toHaveBeenCalled())
    expect(screen.queryByTestId('bell-badge')).not.toBeInTheDocument()
    expect(bell()).toHaveAccessibleName('Avisos. Sin avisos sin leer')
  })

  it.each([
    [1, '1'],
    [9, '9'],
    [10, '9+'],
    [250, '9+'],
  ])('muestra el número real del servidor: %s -> %s', async (unread, text) => {
    serveNotifications([], { unread, pendingResponses: 0 })
    renderBell()
    expect(await screen.findByTestId('bell-badge')).toHaveTextContent(text)
  })

  it('un indicador aparte avisa cuando algo espera una respuesta', async () => {
    serveNotifications([], { unread: 0, pendingResponses: 2 })
    renderBell()
    expect(await screen.findByTestId('bell-pending')).toBeInTheDocument()
    expect(screen.queryByTestId('bell-badge')).not.toBeInTheDocument()
    expect(bell()).toHaveAccessibleName('Avisos. Sin avisos sin leer, 2 esperan tu respuesta')
  })

  it('el nombre accesible dice los dos números', async () => {
    serveNotifications([], { unread: 3, pendingResponses: 1 })
    renderBell()
    await waitFor(() => expect(bell()).toHaveAccessibleName('Avisos. 3 avisos sin leer, 1 espera tu respuesta'))
  })

  it('se actualiza por socket: el evento de contadores cambia la insignia', async () => {
    serveNotifications([], { unread: 1, pendingResponses: 0 })
    const queryClient = newTestClient()
    renderBell(queryClient)
    expect(await screen.findByTestId('bell-badge')).toHaveTextContent('1')

    act(() => {
      queryClient.setQueryData(notificationKeys.summary('user-1'), { unread: 12, pendingResponses: 1 })
    })

    await waitFor(() => expect(screen.getByTestId('bell-badge')).toHaveTextContent('9+'))
    expect(screen.getByTestId('bell-pending')).toBeInTheDocument()
  })

  it('al volver a la pestaña pide de nuevo los contadores', async () => {
    const queryClient = newTestClient()
    renderBell(queryClient)
    await waitFor(() => expect(notificationsApi.getNotificationSummary).toHaveBeenCalledTimes(1))
    // Pasó un buen rato con la pestaña en segundo plano: el dato ya es viejo.
    act(() => {
      queryClient.setQueryData(notificationKeys.summary('user-1'), { unread: 0, pendingResponses: 0 }, { updatedAt: Date.now() - 120_000 })
    })
    serveNotifications([], { unread: 4, pendingResponses: 0 })

    await act(async () => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })

    await waitFor(() => expect(screen.getByTestId('bell-badge')).toHaveTextContent('4'))
  })
})

describe('NotificationBell: abrir', () => {
  it('en PC abre el panel de avisos', async () => {
    const user = userEvent.setup()
    renderBell()
    await user.click(bell())
    const panel = await screen.findByRole('dialog', { name: 'Avisos' })
    expect(within(panel).getByRole('button', { name: 'Cerrar avisos' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Avisos./, hidden: true })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('where')).toHaveTextContent('/cameras')
  })

  it('en celular lleva a la página de avisos', async () => {
    media.desktop = false
    const user = userEvent.setup()
    renderBell()
    await user.click(bell())
    expect(screen.getByTestId('where')).toHaveTextContent('/notifications')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('Escape cierra el panel y el foco vuelve a la campana', async () => {
    const user = userEvent.setup()
    renderBell()
    await user.click(bell())
    await screen.findByRole('dialog', { name: 'Avisos' })

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(bell()).toHaveFocus()
  })

  it('un aviso que pide respuesta y llega con el panel abierto lo cierra para dar paso al pop-up', async () => {
    const queryClient = newTestClient()
    const user = userEvent.setup()
    renderBell(queryClient)
    await user.click(bell())
    await screen.findByRole('dialog', { name: 'Avisos' })

    act(() => {
      insertNewItem(queryClient, 'user-1', makeVehiclePending())
      responseDialog.open('vehicle-1')
    })

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Avisos' })).not.toBeInTheDocument())
  })
})

describe('NotificationBell: panel', () => {
  async function openPanel(items = [makeNotification({ id: 'a', title: 'Llegó la visita de Ana' })], summary = { unread: 1, pendingResponses: 0 }) {
    serveNotifications(items, summary)
    const queryClient = newTestClient()
    const user = userEvent.setup()
    renderBell(queryClient)
    await user.click(bell())
    const panel = await screen.findByRole('dialog', { name: 'Avisos' })
    return { panel, user, queryClient }
  }

  it('cabecera con "N sin leer", enlace "Qué me avisan" y filtros con contadores', async () => {
    const { panel } = await openPanel([makeNotification({ id: 'a' })], { unread: 3, pendingResponses: 2 })
    expect(await within(panel).findByText('3 sin leer')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Qué me avisan' })).toHaveAttribute('href', '/profile/notifications')
    const tabs = within(panel).getByRole('group', { name: 'Filtrar avisos' })
    expect(within(tabs).getByRole('button', { name: /^Sin leer:?\d+$/ })).toHaveTextContent('3')
    expect(within(tabs).getByRole('button', { name: /^Por responder:?\d+$/ })).toHaveTextContent('2')
  })

  it('"Esperan tu respuesta" lleva las tarjetas vigentes arriba y la lista agrupada por día debajo', async () => {
    const { panel } = await openPanel([
      makeVehiclePending(),
      makeIntercomCall({ id: 'call-1' }),
      makeNotification({ id: 'a', title: 'Llegó la visita de Ana', message: 'Entró a pie con su código QR.' }),
    ])
    const section = await within(panel).findByRole('region', { name: 'Esperan tu respuesta' })
    expect(within(section).getByRole('article', { name: 'Vehículo esperando en el portón' })).toBeInTheDocument()
    expect(within(section).getByRole('article', { name: 'Tu visita está en portería' })).toBeInTheDocument()
    expect(within(section).getByLabelText('2 avisos esperan tu respuesta')).toBeInTheDocument()
    expect(await within(panel).findByRole('heading', { name: 'Hoy' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /Llegó la visita de Ana/ })).toBeInTheDocument()
    // Lo que pide respuesta no se repite en la lista.
    expect(within(panel).queryByRole('button', { name: /Vehículo esperando respuesta/ })).not.toBeInTheDocument()
  })

  it('tocar un aviso lo marca leído, cierra el panel y navega a su destino', async () => {
    notificationsApi.markNotificationsAsRead.mockResolvedValue(1)
    const { panel, user } = await openPanel([makeNotification({ id: 'a', title: 'Llegó la visita de Ana', targetPath: '/visits?visit=v-1' })])

    await user.click(await within(panel).findByRole('button', { name: /Llegó la visita de Ana/ }))

    await waitFor(() => expect(notificationsApi.markNotificationsAsRead).toHaveBeenCalledWith(['a']))
    expect(screen.getByTestId('where')).toHaveTextContent('/visits?visit=v-1')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Avisos' })).not.toBeInTheDocument())
  })

  it('un aviso leído no se vuelve a marcar y uno sin destino abre su detalle', async () => {
    const { panel, user } = await openPanel([makeNotification({ id: 'a', title: 'Cambio en tu cuenta', read: true, targetPath: null })])
    await user.click(await within(panel).findByRole('button', { name: /Cambio en tu cuenta/ }))
    expect(notificationsApi.markNotificationsAsRead).not.toHaveBeenCalled()
    expect(screen.getByTestId('where')).toHaveTextContent('/notifications?item=a')
  })

  it('"Marcar todo como leído" avisa cuántos fueron y se desactiva sin avisos sin leer', async () => {
    notificationsApi.markAllNotificationsAsRead.mockResolvedValue(12)
    const { panel, user } = await openPanel([makeNotification({ id: 'a' })], { unread: 12, pendingResponses: 0 })
    notificationsApi.getNotificationSummary.mockResolvedValue({ unread: 0, pendingResponses: 0 })

    await user.click(await within(panel).findByRole('button', { name: 'Marcar todo como leído' }))

    expect(await within(panel).findByText('Marcaste 12 avisos como leídos')).toBeInTheDocument()
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Marcar todo como leído' })).toBeDisabled())
  })

  it('si no se pudo marcar, lo dice', async () => {
    notificationsApi.markAllNotificationsAsRead.mockRejectedValue(new Error('500'))
    const { panel, user } = await openPanel([makeNotification({ id: 'a' })], { unread: 2, pendingResponses: 0 })
    await user.click(await within(panel).findByRole('button', { name: 'Marcar todo como leído' }))
    expect(await within(panel).findByText('No pudimos marcar los avisos como leídos.')).toBeInTheDocument()
  })

  it('el filtro "Sin leer" pide solo los no leídos', async () => {
    const { panel, user } = await openPanel([makeNotification({ id: 'a' }), makeNotification({ id: 'b', read: true, title: 'Ya leído' })], { unread: 1, pendingResponses: 0 })
    await user.click(within(panel).getByRole('button', { name: /^Sin leer:?\d+$/ }))
    await waitFor(() => expect(notificationsApi.listNotifications).toHaveBeenCalledWith(expect.objectContaining({ unread: true })))
    await waitFor(() => expect(within(panel).queryByText('Ya leído')).not.toBeInTheDocument())
  })

  it('"Por responder" muestra solo las tarjetas, o dice que no hay', async () => {
    const first = await openPanel([makeVehiclePending(), makeNotification({ id: 'a', title: 'Otro aviso' })], { unread: 1, pendingResponses: 1 })
    await first.user.click(within(first.panel).getByRole('button', { name: /^Por responder:?\d+$/ }))
    expect(within(first.panel).getByRole('region', { name: 'Esperan tu respuesta' })).toBeInTheDocument()
    expect(within(first.panel).queryByText('Otro aviso')).not.toBeInTheDocument()
  })

  it('"Por responder" sin nada pendiente dice que no hay', async () => {
    const { panel, user } = await openPanel([makeNotification({ id: 'a' })], { unread: 1, pendingResponses: 0 })
    await user.click(within(panel).getByRole('button', { name: /^Por responder:?\d+$/ }))
    expect(await within(panel).findByText('No tienes avisos por responder.')).toBeInTheDocument()
  })

  it('"Ver todos los avisos" lleva a la página', async () => {
    const { panel, user } = await openPanel()
    await user.click(within(panel).getByRole('button', { name: 'Ver todos los avisos' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/notifications')
  })

  it('muestra el esqueleto mientras carga, no "estás al día"', async () => {
    notificationsApi.listNotifications.mockReturnValue(new Promise(() => undefined))
    const user = userEvent.setup()
    renderBell()
    await user.click(bell())
    const panel = await screen.findByRole('dialog', { name: 'Avisos' })
    expect(within(panel).getByText('Cargando avisos').closest('[role="status"]')).toHaveAttribute('aria-busy', 'true')
    expect(within(panel).queryByText('Estás al día.')).not.toBeInTheDocument()
  })

  it('sin avisos dice "Estás al día."', async () => {
    const { panel } = await openPanel([], { unread: 0, pendingResponses: 0 })
    expect(await within(panel).findByText('Estás al día.')).toBeInTheDocument()
  })

  it('un error se ve distinto de "no hay nada" y se puede reintentar', async () => {
    serveNotifications([], { unread: 0, pendingResponses: 0 })
    notificationsApi.listNotifications.mockRejectedValue(new Error('500'))
    const user = userEvent.setup()
    renderBell()
    await user.click(bell())
    const panel = await screen.findByRole('dialog', { name: 'Avisos' })
    expect(await within(panel).findByRole('alert')).toHaveTextContent('No pudimos cargar tus avisos')
    expect(within(panel).queryByText('Estás al día.')).not.toBeInTheDocument()

    serveNotifications([makeNotification({ id: 'a', title: 'Ya cargó' })], { unread: 1, pendingResponses: 0 })
    await user.click(within(panel).getByRole('button', { name: 'Reintentar' }))
    expect(await within(panel).findByText('Ya cargó')).toBeInTheDocument()
  })

  it('con el filtro "Sin leer" y nada que mostrar ofrece quitar el filtro', async () => {
    const { panel, user } = await openPanel([makeNotification({ id: 'a', read: true })], { unread: 0, pendingResponses: 0 })
    await user.click(within(panel).getByRole('button', { name: /^Sin leer:?\d+$/ }))
    expect(await within(panel).findByText('No hay avisos con este filtro')).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Quitar filtros' }))
    expect(await within(panel).findByRole('button', { name: /Llegó la visita/ })).toBeInTheDocument()
  })

  it('sin conexión en vivo lo avisa y deja reintentar', async () => {
    socket.status = 'idle'
    const { panel } = await openPanel()
    expect(await within(panel).findByText(/Sin conexión en vivo/)).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('con conexión en vivo no muestra ese aviso', async () => {
    const { panel } = await openPanel()
    await within(panel).findByRole('button', { name: /Llegó la visita/ })
    expect(within(panel).queryByText(/Sin conexión en vivo/)).not.toBeInTheDocument()
  })

  it('"1 aviso nuevo": llega uno mientras se mira, no mueve la lista y al tocarlo aparece', async () => {
    const first = makeNotification({ id: 'a', title: 'Aviso viejo' })
    const { panel, user, queryClient } = await openPanel([first])
    await within(panel).findByText('Aviso viejo')

    const fresh = makeNotification({ id: 'b', title: 'Aviso recién llegado' })
    serveNotifications([fresh, first], { unread: 2, pendingResponses: 0 })
    act(() => {
      insertNewItem(queryClient, 'user-1', fresh)
    })

    const button = await within(panel).findByRole('button', { name: '1 aviso nuevo' })
    expect(within(panel).queryByText('Aviso recién llegado')).not.toBeInTheDocument()

    await user.click(button)

    expect(await within(panel).findByText('Aviso recién llegado')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: '1 aviso nuevo' })).not.toBeInTheDocument()
  })

  it('"Ver más" pide la página siguiente por cursor', async () => {
    serveNotifications([], { unread: 0, pendingResponses: 0 })
    notificationsApi.listNotifications
      .mockResolvedValueOnce({ notifications: [], total: 0, unreadCount: 0, pendingResponseCount: 0, nextCursor: null, hasMore: false })
      .mockResolvedValue({ notifications: [makeNotification({ id: 'a', title: 'Primero' })], total: 2, unreadCount: 0, pendingResponseCount: 0, nextCursor: 'c1', hasMore: true })
    const user = userEvent.setup()
    renderBell()
    await user.click(bell())
    const panel = await screen.findByRole('dialog', { name: 'Avisos' })
    await within(panel).findByText('Primero')
    notificationsApi.listNotifications.mockResolvedValue({ notifications: [makeNotification({ id: 'b', title: 'Segundo' })], total: 2, unreadCount: 0, pendingResponseCount: 0, nextCursor: null, hasMore: false })

    await user.click(within(panel).getByRole('button', { name: 'Ver más' }))

    expect(await within(panel).findByText('Segundo')).toBeInTheDocument()
    expect(notificationsApi.listNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c1' }))
  })
})
