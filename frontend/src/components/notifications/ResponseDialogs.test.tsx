import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GlobalApprovalDialogs } from '@/components/GlobalApprovalDialogs'
import { useRegisterArrivalCard } from '@/hooks/arrivalCardPresence'
import { applyNotificationPatch, insertNewItem, notificationKeys } from '@/helpers/notificationsCache'
import { makeIntercomCall, makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { NotificationItem } from '@/types/notifications'
import { residentDirectCall } from '@/services/residentDirectCall'
import { SETTLED_CLOSE_OTHER_MS } from './ResponseDialogs'
import { responseDialog } from './responseDialogStore'

const api = vi.hoisted(() => ({ listNotifications: vi.fn(), getNotificationSummary: vi.fn() }))
vi.mock('@/api/NotificationsAPI', () => api)

const authState = vi.hoisted(() => ({ user: { id: 'user-1', name: 'Ana Soto' } as { id: string; name: string } | undefined }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: authState.user }) }))

const detections = vi.hoisted(() => ({
  respondToPendingDetection: vi.fn(),
  checkPendingDetectionStatus: vi.fn(),
  listPendingDetections: vi.fn(),
}))
vi.mock('@/api/PendingDetectionsAPI', () => detections)
const attempt = {
  id: 'attempt-1',
  decision: 'Pendiente',
  reason: 'Vehículo no registrado y sin visita autorizada',
  createdAt: new Date().toISOString(),
  requestedByCamera: { id: 'cam-1', name: 'Portón HD' },
  detection: { id: 'det-1', plate: 'KJHS42', cameraName: 'Portón HD', hasFrame: true, createdAt: new Date().toISOString() },
}
vi.mock('@/lib/axios', () => ({
  default: {
    get: vi.fn((url: string) =>
      url.includes('/detections/plates/attempts/') ? Promise.resolve({ data: attempt }) : Promise.reject(new Error('sin ruta')),
    ),
    post: vi.fn(() => Promise.resolve({ data: { active: true } })),
  },
}))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('@/hooks/useGateSafetyStatus', () => ({ useGateSafetyStatus: () => 'clear' }))
vi.mock('@/components/media/AuthenticatedImage', () => ({ AuthenticatedImage: () => <img alt="Imagen del vehículo en el portón" /> }))
vi.mock('@/services/WebSocketService', () => ({
  webSocketService: { onStatusChange: () => () => undefined, getStatus: () => 'connected', onDirectCall: () => () => undefined },
}))

function ArrivalCardStub() {
  useRegisterArrivalCard()
  return null
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
}

function serve(items: NotificationItem[]) {
  api.listNotifications.mockResolvedValue({
    notifications: items,
    total: items.length,
    unreadCount: 0,
    pendingResponseCount: items.length,
    nextCursor: null,
    hasMore: false,
  })
}

function renderDialogs(route = '/visits', queryClient = newClient()) {
  return renderWithProviders(
    <>
      <GlobalApprovalDialogs />
      <Link to="/otra">ir a otra</Link>
    </>,
    { route, queryClient },
  )
}

const dialog = () => screen.queryByRole('dialog')

beforeEach(() => {
  vi.clearAllMocks()
  authState.user = { id: 'user-1', name: 'Ana Soto' }
  api.getNotificationSummary.mockResolvedValue({ unread: 0, pendingResponses: 0 })
  detections.checkPendingDetectionStatus.mockResolvedValue({ active: true })
  responseDialog.reset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('pop-up de avisos que piden respuesta', () => {
  it('salta cuando hay un vehículo esperando, con la tarjeta y sus botones', async () => {
    serve([makeVehiclePending()])
    renderDialogs()

    const open = await screen.findByRole('dialog')
    expect(within(open).getByRole('heading', { name: 'Vehículo esperando respuesta' })).toBeInTheDocument()
    await waitFor(() => expect(within(open).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled())
    expect(within(open).getByRole('button', { name: 'Aprobar sin abrir' })).toBeEnabled()
    expect(within(open).getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(within(open).getByRole('button', { name: 'Cerrar sin responder' })).toBeInTheDocument()
  })

  it('quien decide ve la patente completa y el motivo de la espera, no solo la patente enmascarada', async () => {
    serve([makeVehiclePending()])
    renderDialogs()

    const open = await screen.findByRole('dialog')
    expect(await within(open).findByRole('img', { name: 'Patente KJHS42' })).toBeInTheDocument()
    expect(open).toHaveTextContent('La patente no está registrada y no hay una visita autorizada.')
    expect(open).toHaveTextContent('Portón HD')
  })

  it('al cerrarlo sin responder no se pierde: sigue pendiente y no vuelve a saltar ni al navegar', async () => {
    serve([makeVehiclePending()])
    const user = userEvent.setup()
    const { queryClient } = renderDialogs()
    await screen.findByRole('dialog')

    await user.click(screen.getByRole('button', { name: 'Cerrar sin responder' }))
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())

    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending('user-1'))?.[0]).toMatchObject({ id: 'vehicle-1', status: 'pending' })
    await user.click(screen.getByRole('link', { name: 'ir a otra' }))
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: notificationKeys.pending('user-1') })
    })
    expect(dialog()).not.toBeInTheDocument()
  })

  it('con varios pendientes salta uno a la vez, el que vence antes primero, y cada uno una sola vez', async () => {
    serve([makeVehiclePending({ id: 'tarde' }, 50_000), makeVehiclePending({ id: 'pronto', title: 'Pronto' }, 10_000)])
    const user = userEvent.setup()
    renderDialogs()

    expect(await screen.findByRole('heading', { name: 'Pronto' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cerrar sin responder' }))
    expect(await screen.findByRole('heading', { name: 'Vehículo esperando respuesta' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cerrar sin responder' }))
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dialog()).not.toBeInTheDocument()
  })

  it('un aviso que llega después, con la app visible, también salta (el servidor no manda el aviso externo y este pop-up lo cubre)', async () => {
    serve([])
    const { queryClient } = renderDialogs()
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalled())
    await waitFor(() => expect(queryClient.getQueryData(notificationKeys.pending('user-1'))).toEqual([]))

    act(() => {
      insertNewItem(queryClient, 'user-1', makeVehiclePending({ id: 'nuevo' }))
    })

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('si otra persona responde mientras está abierto, lo refleja y se cierra solo', async () => {
    serve([makeVehiclePending()])
    const { queryClient } = renderDialogs()
    await screen.findByRole('dialog')
    vi.useFakeTimers({ shouldAdvanceTime: true })

    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['vehicle-1'], {
        status: 'resolved',
        resolution: 'approved',
        resolvedAt: new Date().toISOString(),
        resolvedBy: { id: 'u-2', name: 'Pedro Soto' },
      })
    })

    expect(await screen.findByText(/Pedro Soto lo dejó entrar/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    expect(dialog()).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED_CLOSE_OTHER_MS + 500)
    })
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
  })

  it('si vence mientras está abierto, lo dice y se cierra', async () => {
    serve([makeVehiclePending()])
    const { queryClient } = renderDialogs()
    await screen.findByRole('dialog')
    vi.useFakeTimers({ shouldAdvanceTime: true })

    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['vehicle-1'], { status: 'expired', resolution: 'expired', resolvedBy: null })
    })

    expect(await screen.findByText('Venció sin respuesta. El portón no se abrió.')).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLED_CLOSE_OTHER_MS + 500)
    })
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
  })

  it('si la persona aprueba y el portón no responde, el pop-up se queda hasta "Entendido"', async () => {
    serve([makeVehiclePending()])
    detections.respondToPendingDetection.mockResolvedValue({ gate: { opened: false, modules: 0 } })
    const user = userEvent.setup()
    renderDialogs()
    await screen.findByRole('dialog')

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('el portón no respondió')
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(dialog()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Entendido' }))
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
  })

  it('la llamada del citófono salta, salvo que la vista de visitas ya la muestre en su tarjeta', async () => {
    serve([makeIntercomCall()])
    const first = renderDialogs()
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    first.unmount()
    responseDialog.reset()

    serve([makeIntercomCall()])
    renderWithProviders(
      <>
        <ArrivalCardStub />
        <GlobalApprovalDialogs />
      </>,
      { route: '/visits', queryClient: newClient() },
    )
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dialog()).not.toBeInTheDocument()
  })

  it('con una llamada directa con cámaras el pop-up se ensancha para el video y vuelve a su ancho al colgar', async () => {
    const track = { kind: 'audio', stop: vi.fn() }
    residentDirectCall.reset({
      api: {
        start: vi.fn(async () => ({
          sessionId: 'session-1',
          callId: '0f8b2c1e-6666-4666-8666-666666666666',
          side: 'resident' as const,
          phase: 'ringing' as const,
          connectTimeoutMs: 30_000,
          maxDurationMs: 180_000,
          entranceCameras: [{ id: 'cam-1', name: 'Acceso HD' }],
        })),
        signal: vi.fn(async () => 'v=0 answer'),
        end: vi.fn(async () => true),
      },
      requestMicrophone: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) as unknown as MediaStream,
      connectMedia: async () => ({ close: vi.fn(), resumePlayback: vi.fn(async () => true) }),
      isSupported: () => true,
      now: () => Date.now(),
    })
    serve([makeIntercomCall()])
    renderDialogs()
    const open = await screen.findByRole('dialog')
    const panel = () => open.querySelector('[data-layout]') as HTMLElement
    expect(panel()).toHaveClass('max-w-md')

    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    await within(open).findByRole('region', { name: 'Llamada con la visita' })
    expect(panel()).toHaveClass('max-w-5xl')
    expect(within(open).getByRole('button', { name: 'Colgar' })).toBeInTheDocument()
    expect(within(open).getByRole('region', { name: 'Cámaras de la entrada' })).toBeInTheDocument()

    act(() => residentDirectCall.hangUp())
    await waitFor(() => expect(panel()).toHaveClass('max-w-md'))
    expect(within(open).queryByRole('region', { name: 'Llamada con la visita' })).not.toBeInTheDocument()
    residentDirectCall.reset()
  })

  it('las alertas del Guardián no saltan como pop-up de respuesta', async () => {
    serve([makeNotification({ eventKey: 'guardian.alert', urgency: 'needs-response', needsResponse: true, status: 'pending', expiresAt: new Date(Date.now() + 60_000).toISOString() })])
    renderDialogs()
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dialog()).not.toBeInTheDocument()
  })

  it.each(['/digital-concierge', '/digital-concierge/'])('no aparece en el kiosko (%s)', async (route) => {
    serve([makeVehiclePending()])
    renderDialogs(route)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(api.listNotifications).not.toHaveBeenCalled()
    expect(dialog()).not.toBeInTheDocument()
  })

  it('sin sesión no hace nada', async () => {
    authState.user = undefined
    serve([makeVehiclePending()])
    renderDialogs()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dialog()).not.toBeInTheDocument()
  })

  it('el "Ver" de una tarjeta lo abre aunque ya hubiera saltado antes', async () => {
    serve([makeVehiclePending()])
    const user = userEvent.setup()
    renderDialogs()
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Cerrar sin responder' }))
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())

    act(() => responseDialog.open('vehicle-1'))

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})

describe('pop-up con una llamada directa en curso', () => {
  const CALL_ID = '0f8b2c1e-7777-4777-8777-777777777777'

  function callDeps(cameras: { id: string; name: string }[], start?: () => Promise<unknown>) {
    const track = { kind: 'audio', stop: vi.fn() }
    const api = {
      start: vi.fn(
        start ??
          (async () => ({
            sessionId: 'session-1',
            callId: CALL_ID,
            side: 'resident' as const,
            phase: 'ringing' as const,
            connectTimeoutMs: 30_000,
            maxDurationMs: 180_000,
            entranceCameras: cameras,
          })),
      ),
      signal: vi.fn(async () => 'v=0 answer'),
      end: vi.fn(async () => true),
    }
    residentDirectCall.reset({
      api: api as never,
      requestMicrophone: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) as unknown as MediaStream,
      connectMedia: async () => ({ close: vi.fn(), resumePlayback: vi.fn(async () => true) }),
      isSupported: () => true,
      now: () => Date.now(),
    })
    return { api }
  }

  const CAMS = [{ id: 'cam-1', name: 'Acceso HD' }]
  const panelOf = (dialog: HTMLElement) => dialog.querySelector('[data-layout]') as HTMLElement

  afterEach(() => {
    vi.unstubAllGlobals()
    residentDirectCall.reset()
  })

  it('regresión I1: si el aviso vence con la llamada viva el pop-up no se cierra y "Colgar" sigue a mano; al colgar se cierra', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { api } = callDeps(CAMS)
    serve([makeIntercomCall({ expiresAt: new Date(Date.now() + 2_000).toISOString() })])
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderDialogs()
    const open = await screen.findByRole('dialog')
    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    const panel = await within(open).findByRole('region', { name: 'Llamada con la visita' })

    // Pasa el vencimiento y de sobra el tiempo con el que se cerraría un aviso resuelto.
    await act(() => vi.advanceTimersByTimeAsync(SETTLED_CLOSE_OTHER_MS + 5_000))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Colgar' })).toBeEnabled()
    // Ya no hay nada que decidir: las decisiones se apagan, colgar no.
    expect(within(panel).getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(within(panel).getByRole('button', { name: 'Rechazar' })).toBeDisabled()

    await user.click(within(panel).getByRole('button', { name: 'Colgar' }))
    expect(api.end).toHaveBeenCalledWith('session-1')
    await act(() => vi.advanceTimersByTimeAsync(SETTLED_CLOSE_OTHER_MS + 500))
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
  })

  it('regresión I1: si el aviso sale de la lista con la llamada viva, se cuelga (el micrófono no queda abierto) y el pop-up se cierra', async () => {
    const { api } = callDeps(CAMS)
    serve([makeIntercomCall()])
    const { queryClient } = renderDialogs()
    const open = await screen.findByRole('dialog')
    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    await within(open).findByRole('region', { name: 'Llamada con la visita' })

    act(() => {
      queryClient.setQueryData<NotificationItem[]>(notificationKeys.pending('user-1'), [])
    })
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
    expect(api.end).toHaveBeenCalledWith('session-1')
    expect(residentDirectCall.isLive()).toBe(false)
  })

  it('cerrar el pop-up (la X) con la llamada viva la cuelga', async () => {
    const { api } = callDeps(CAMS)
    serve([makeIntercomCall()])
    const user = userEvent.setup()
    renderDialogs()
    const open = await screen.findByRole('dialog')
    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    await within(open).findByRole('region', { name: 'Llamada con la visita' })

    await user.click(within(open).getByRole('button', { name: 'Cerrar sin responder' }))
    expect(api.end).toHaveBeenCalledWith('session-1')
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
  })

  it('regresión I2: la visita que insiste deja su mensaje y "última solicitud" dentro de la consola', async () => {
    callDeps(CAMS)
    serve([makeIntercomCall({}, { attempt: 2, visitorMessage: 'Dejé un paquete en la reja' })])
    renderDialogs()
    const open = await screen.findByRole('dialog')
    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    const panel = await within(open).findByRole('region', { name: 'Llamada con la visita' })
    const bar = within(panel.querySelector('footer') as HTMLElement)
    expect(bar.getByRole('note')).toHaveTextContent('Dejé un paquete en la reja')
    expect(bar.getByText('Es la última solicitud de esta llamada.')).toBeInTheDocument()
  })

  it('celular apaisado: la consola ocupa toda la pantalla (hoja a pantalla completa, sin agarradera)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-height: 500px'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }))
    callDeps(CAMS)
    serve([makeIntercomCall()])
    renderDialogs()
    const open = await screen.findByRole('dialog')
    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    await within(open).findByRole('region', { name: 'Llamada con la visita' })
    const panel = panelOf(open)
    expect(panel).toHaveAttribute('data-layout', 'mobile')
    expect(panel).toHaveClass('h-full', 'max-h-full', 'w-full')
    expect(panel).not.toHaveClass('rounded-t-[22px]')
  })

  it('sin cámaras el ancho no cambia entre "tomando" y "sonando": se decide por lo que tenía la última llamada', async () => {
    // Primera llamada: el kiosco no tiene cámaras (se sabe al sonar).
    callDeps([])
    serve([makeIntercomCall()])
    renderDialogs()
    const open = await screen.findByRole('dialog')
    await act(async () => {
      await residentDirectCall.start('session-1')
    })
    await within(open).findByRole('region', { name: 'Llamada con la visita' })
    expect(panelOf(open)).toHaveClass('max-w-md')
    act(() => residentDirectCall.hangUp())

    // Segunda: mientras se toma (aún sin respuesta del servidor) ya usa el ancho sin video.
    let resolveStart: (value: unknown) => void = () => undefined
    callDeps(CAMS, () => new Promise((resolve) => (resolveStart = resolve)))
    act(() => {
      void residentDirectCall.start('session-1')
    })
    await within(open).findByRole('region', { name: 'Llamada con la visita' })
    expect(panelOf(open)).toHaveClass('max-w-md')
    expect(panelOf(open)).not.toHaveClass('max-w-5xl')

    // Con cámaras confirmadas, se ensancha; y la siguiente llamada ya parte ancha.
    await act(async () => {
      resolveStart({ sessionId: 'session-1', callId: CALL_ID, side: 'resident', phase: 'ringing', connectTimeoutMs: 30_000, maxDurationMs: 180_000, entranceCameras: CAMS })
    })
    await waitFor(() => expect(panelOf(open)).toHaveClass('max-w-5xl'))
  })
})
