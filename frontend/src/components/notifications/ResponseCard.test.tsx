import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { resetServerClock, syncServerClock } from '@/helpers/serverClock'
import { applyNotificationPatch, notificationKeys } from '@/helpers/notificationsCache'
import { makeIntercomCall, makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { NotificationItem } from '@/types/notifications'
import { ResponseCard } from './ResponseCard'
import { responseDialog, useOpenResponseId } from './responseDialogStore'
import { residentDirectCall } from '@/services/residentDirectCall'

const detections = vi.hoisted(() => ({
  respondToPendingDetection: vi.fn(),
  checkPendingDetectionStatus: vi.fn(),
  listPendingDetections: vi.fn(),
}))
vi.mock('@/api/PendingDetectionsAPI', () => detections)

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1', name: 'Ana Soto' } }) }))
const gateSafety = vi.hoisted(() => ({ status: 'clear' as string }))
vi.mock('@/hooks/useGateSafetyStatus', () => ({ useGateSafetyStatus: () => gateSafety.status }))
vi.mock('@/components/media/AuthenticatedImage', () => ({
  AuthenticatedImage: ({ path, alt, expandable }: { path: string; alt: string; expandable?: boolean }) => (
    <img alt={alt} data-path={path} data-expandable={expandable ? 'yes' : 'no'} />
  ),
}))
const permissions = vi.hoisted(() => ({ granted: new Set<string>(), superAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (name: string) => permissions.granted.has(name), isSuperAdmin: permissions.superAdmin }),
}))

const NOW = new Date('2026-12-09T18:00:00.000Z')
const iso = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString()

/** Lo que responde `GET /detections/plates/attempts/:id` (contrato 2.4). */
function attemptResponse(overrides: Record<string, unknown> = {}) {
  return {
    id: 'attempt-1',
    decision: 'Pendiente',
    reason: 'Vehículo no registrado y sin visita autorizada',
    createdAt: iso(-18_000),
    expiresAt: iso(42_000),
    requestedByCamera: { id: 'cam-1', name: 'Portón HD' },
    detection: { id: 'det-1', plate: 'KJHS42', cameraName: 'Portón HD', hasFrame: true, hasCrop: true, createdAt: iso(-18_000) },
    ...overrides,
  }
}

/** `GET /concierge/session/:id/request`. */
function requestResponse(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'session-1',
    visitId: '11111111-1111-4111-8111-111111111111',
    awaitingResponse: true,
    visitorName: 'Ana Pérez',
    plate: 'BBCD12',
    unitIdentifier: 'A-303',
    requestedAt: iso(-120_000),
    expiresAt: iso(14 * 60_000 + 40_000),
    ...overrides,
  }
}

function routeGets(routes: { attempt?: () => unknown; request?: () => unknown; anomaly?: () => unknown } = {}) {
  apiMock.get.mockImplementation((url: string) => {
    if (url.includes('/detections/plates/attempts/')) return Promise.resolve({ data: (routes.attempt ?? attemptResponse)() })
    if (url.includes('/concierge/session/') && url.endsWith('/request')) return Promise.resolve({ data: (routes.request ?? requestResponse)() })
    if (url.includes('/anomalies/')) return Promise.resolve({ data: (routes.anomaly ?? (() => ({ id: 'an-1', status: 'open' })))() })
    return Promise.reject(new ApiError('sin ruta', 404))
  })
}

function vehicle(overrides: Partial<NotificationItem> = {}, expiresInMs = 42_000): NotificationItem {
  return makeVehiclePending({ createdAt: iso(-18_000), expiresAt: iso(expiresInMs), ...overrides })
}

function intercom(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return makeIntercomCall({ createdAt: iso(-120_000), expiresAt: iso(14 * 60_000 + 40_000), ...overrides })
}

function Probe() {
  const id = useOpenResponseId()
  const { pathname, search } = useLocation()
  return (
    <>
      <p data-testid="dialog-id">{id ?? 'none'}</p>
      <p data-testid="path">{pathname + search}</p>
    </>
  )
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
}

/** La tarjeta como la ve la app: el aviso sale de la caché, así los cambios del servidor o de la propia respuesta la actualizan. */
function renderCard(item: NotificationItem, layout: 'card' | 'dialog' = 'card', queryClient = newClient()) {
  function Live() {
    const { data } = useQuery({ queryKey: notificationKeys.pending('user-1'), queryFn: () => [item], staleTime: Infinity })
    return <>{data?.map((current) => <ResponseCard key={current.id} item={current} layout={layout} />)}</>
  }
  queryClient.setQueryData(notificationKeys.pending('user-1'), [item])
  return renderWithProviders(
    <>
      <Live />
      <Probe />
    </>,
    { queryClient },
  )
}

function cachedItem(queryClient: QueryClient): NotificationItem | undefined {
  return queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending('user-1'))?.[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW })
  responseDialog.reset()
  resetServerClock()
  gateSafety.status = 'clear'
  permissions.granted = new Set()
  permissions.superAdmin = false
  detections.checkPendingDetectionStatus.mockResolvedValue({ active: true })
  routeGets()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Pinta la tarjeta y espera a que el servidor confirme que sigue vigente (los botones se habilitan). */
async function renderReady(item: NotificationItem, layout: 'card' | 'dialog' = 'card', queryClient = newClient()) {
  const view = renderCard(item, layout, queryClient)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled())
  return view
}

function setup() {
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
}

describe('ResponseCard: vehículo esperando en el portón', () => {
  it('mientras carga el detalle muestra la patente enmascarada del aviso y los tres botones', async () => {
    apiMock.get.mockReturnValue(new Promise(() => undefined))
    renderCard(vehicle())

    const card = screen.getByRole('article', { name: 'Vehículo esperando en el portón' })
    expect(within(card).getByText('KJ••42')).toBeInTheDocument()
    expect(card).toHaveTextContent('Portón HD')
    expect(card).toHaveTextContent('Vence en')
    expect(card).toHaveTextContent('0:42')
    expect(within(card).getByRole('button', { name: 'Rechazar' })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Ver' })).toBeEnabled()
    expect(within(card).getByAltText('Imagen del vehículo en el portón')).toHaveAttribute('data-path', expect.stringContaining('det-1'))
  })

  it('quien decide ve la patente COMPLETA, el motivo en lenguaje llano, la cámara, la hora y el cuadro ampliable', async () => {
    await renderReady(vehicle())

    const card = screen.getByRole('article', { name: 'Vehículo esperando en el portón' })
    expect(within(card).getByRole('img', { name: 'Patente KJHS42' })).toBeInTheDocument()
    expect(within(card).queryByText('KJ••42')).not.toBeInTheDocument()
    expect(card).toHaveTextContent('La patente no está registrada y no hay una visita autorizada.')
    expect(card).toHaveTextContent('Portón HD · 14:59')
    expect(card).toHaveTextContent('hace 18 s')
    expect(within(card).getByAltText('Imagen del vehículo en el portón')).toHaveAttribute('data-expandable', 'yes')
    expect(within(card).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
    expect(within(card).getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(apiMock.get).toHaveBeenCalledWith('/detections/plates/attempts/attempt-1')
  })

  it('si el detalle falla deja la patente enmascarada y ofrece ver en Trazabilidad', async () => {
    apiMock.get.mockRejectedValue(new ApiError('Servidor caído', 500))
    const user = setup()
    renderCard(vehicle())

    expect(await screen.findByText('No pudimos cargar la patente completa.')).toBeInTheDocument()
    expect(screen.getByText('KJ••42')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver en Trazabilidad' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/traceability/attempt-1')
  })

  it('sin permiso para leer el intento (403) usa la lista de pendientes', async () => {
    apiMock.get.mockRejectedValue(new ApiError('Forbidden', 403))
    detections.listPendingDetections.mockResolvedValue([
      {
        id: 'attempt-1',
        decision: 'Pendiente',
        reason: 'Vehículo inactivo - requiere aprobación',
        detection: { id: 'det-1', plate: 'KJHS42', hasFrame: true, createdAt: iso(-18_000) },
      },
    ])
    renderCard(vehicle())

    expect(await screen.findByRole('img', { name: 'Patente KJHS42' })).toBeInTheDocument()
    expect(screen.getByText('El vehículo está registrado, pero figura inactivo.')).toBeInTheDocument()
  })

  it('los botones esperan a que el servidor confirme que el intento sigue vigente', async () => {
    let confirm: (value: { active: boolean }) => void = () => undefined
    detections.checkPendingDetectionStatus.mockReturnValue(new Promise((resolve) => (confirm = resolve)))
    renderCard(vehicle())

    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    await act(async () => {
      confirm({ active: true })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled())
    expect(detections.checkPendingDetectionStatus).toHaveBeenCalledWith('attempt-1')
  })

  it('si el servidor dice que ya no está activo, bloquea los botones y dice por qué', async () => {
    detections.checkPendingDetectionStatus.mockResolvedValue({ active: false, reason: 'Esta detección ya fue respondida.' })
    renderCard(vehicle())

    expect(await screen.findByText('Esta detección ya fue respondida.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
    expect(detections.respondToPendingDetection).not.toHaveBeenCalled()
  })

  it('si no se puede revisar el estado (sin red) no bloquea: el envío informa', async () => {
    detections.checkPendingDetectionStatus.mockRejectedValue(new Error('sin red'))
    renderCard(vehicle())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled())
  })

  it('en la tarjeta también se puede "Aprobar sin abrir el portón", que no lo mueve', async () => {
    detections.respondToPendingDetection.mockResolvedValue({ gate: null })
    const user = setup()
    await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: /Aprobar sin abrir el portón/ }))

    await waitFor(() =>
      expect(detections.respondToPendingDetection).toHaveBeenCalledWith('attempt-1', 'approved', expect.any(String), { openGate: false }),
    )
    expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado, sin abrir el portón')
  })

  it('avisa si hay una persona en la puerta peatonal, también en la tarjeta', async () => {
    gateSafety.status = 'occupied'
    await renderReady(vehicle())
    expect(screen.getByText('Hay una persona en la puerta peatonal')).toBeInTheDocument()
  })

  it('la barra de tiempo es accesible y no depende solo del color', () => {
    renderCard(vehicle())
    const bar = screen.getByRole('progressbar', { name: 'Tiempo para responder' })
    expect(bar).toHaveAttribute('aria-valuenow', '42')
    expect(bar).toHaveAttribute('aria-valuemax', '60')
    expect(bar).toHaveAttribute('aria-valuetext', 'Quedan 42 segundos')
    expect(screen.queryByText('Queda poco')).not.toBeInTheDocument()
  })

  it('con 15 segundos o menos lo dice con texto además del color', () => {
    renderCard(vehicle({}, 12_000))
    expect(screen.getByText('Queda poco')).toBeInTheDocument()
    expect(screen.getByText('0:12')).toBeInTheDocument()
  })

  it('la cuenta regresiva baja sola', async () => {
    renderCard(vehicle())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.getByText('0:32')).toBeInTheDocument()
  })

  it('al llegar a cero la tarjeta pasa a vencida sin esperar al servidor', async () => {
    renderCard(vehicle({}, 5_000))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })
    expect(screen.getByText('Venció sin respuesta. El portón no se abrió.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('"Dejar entrar" abre el portón con el flujo de siempre y la tarjeta queda resuelta por mí', async () => {
    detections.respondToPendingDetection.mockResolvedValue({ gate: { opened: true, modules: 1 } })
    const user = setup()
    const { queryClient } = await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() =>
      expect(detections.respondToPendingDetection).toHaveBeenCalledWith('attempt-1', 'approved', 'Aprobado manualmente por conserje', { openGate: true }),
    )
    expect(await screen.findByText('Dejaste entrar el vehículo')).toBeInTheDocument()
    expect(toastMock.success).toHaveBeenCalledWith('Orden enviada al portón')
    expect(cachedItem(queryClient)).toMatchObject({ status: 'resolved', resolution: 'approved', resolvedByMe: true, read: true })
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
  })

  it('"Rechazar" lo niega', async () => {
    detections.respondToPendingDetection.mockResolvedValue({ gate: null })
    const user = setup()
    const { queryClient } = await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Rechazar' }))

    await waitFor(() =>
      expect(detections.respondToPendingDetection).toHaveBeenCalledWith('attempt-1', 'denied', 'Rechazado manualmente por conserje', { openGate: true }),
    )
    expect(await screen.findByText('Rechazaste el vehículo')).toBeInTheDocument()
    expect(cachedItem(queryClient)).toMatchObject({ status: 'resolved', resolution: 'rejected' })
  })

  it('en el pop-up también está "Aprobar sin abrir", que no mueve el portón', async () => {
    detections.respondToPendingDetection.mockResolvedValue({ gate: null })
    const user = setup()
    await renderReady(vehicle(), 'dialog')

    await user.click(screen.getByRole('button', { name: 'Aprobar sin abrir' }))

    await waitFor(() =>
      expect(detections.respondToPendingDetection).toHaveBeenCalledWith('attempt-1', 'approved', expect.any(String), { openGate: false }),
    )
    expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado, sin abrir el portón')
  })

  it('mientras se envía, el botón lo dice y los demás quedan bloqueados', async () => {
    let finish: (value: unknown) => void = () => undefined
    detections.respondToPendingDetection.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const user = setup()
    await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('button', { name: 'Abriendo…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
    await act(async () => {
      finish({ gate: { opened: true, modules: 1 } })
    })
  })

  it('aprobada pero el portón no respondió: el aviso se queda a la vista', async () => {
    detections.respondToPendingDetection.mockResolvedValue({ gate: { opened: false, modules: 0 } })
    const user = setup()
    await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Aprobado, pero el portón no respondió')
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(responseDialog.isHeld('vehicle-1')).toBe(true)
  })

  it('error al enviar la orden: lo dice y ofrece "Reintentar" sin perder la cuenta regresiva', async () => {
    detections.respondToPendingDetection.mockRejectedValueOnce(new ApiError('Servidor caído', 503))
    const user = setup()
    await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos enviar la orden. Reintenta.')
    expect(screen.getByText('0:42')).toBeInTheDocument()
    detections.respondToPendingDetection.mockResolvedValueOnce({ gate: { opened: true, modules: 1 } })

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(detections.respondToPendingDetection).toHaveBeenCalledTimes(2))
    expect(detections.respondToPendingDetection).toHaveBeenLastCalledWith('attempt-1', 'approved', expect.any(String), { openGate: true })
    expect(await screen.findByText('Dejaste entrar el vehículo')).toBeInTheDocument()
  })

  it('sin red también se puede reintentar', async () => {
    detections.respondToPendingDetection.mockRejectedValueOnce(new ApiError('Network Error', null))
    const user = setup()
    await renderReady(vehicle())
    await user.click(screen.getByRole('button', { name: 'Rechazar' }))
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('sin permiso para abrir el portón (403): muestra el motivo y deja rechazar', async () => {
    detections.respondToPendingDetection.mockRejectedValue(new ApiError('Tu cuenta no puede abrir el portón.', 403))
    const user = setup()
    await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Tu cuenta no puede abrir el portón.')
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
  })

  it('otra persona ya respondió (409): pasa a resuelta, sin inventar qué decidió', async () => {
    detections.respondToPendingDetection.mockRejectedValue(new ApiError('ya respondida', 409))
    const user = setup()
    const { queryClient } = await renderReady(vehicle())

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByText('Otra persona respondió.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    expect(cachedItem(queryClient)).toMatchObject({ status: 'resolved' })
  })

  it('la espera venció antes de responder (400): pasa a vencida', async () => {
    detections.respondToPendingDetection.mockRejectedValue(new ApiError('venció', 400))
    const user = setup()
    await renderReady(vehicle())
    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))
    expect(await screen.findByText('Venció sin respuesta. El portón no se abrió.')).toBeInTheDocument()
  })

  it('respondida por otra persona: sin botones, dice quién y cuándo, y deja "Ver"', () => {
    renderCard(
      vehicle({
        status: 'resolved',
        resolution: 'approved',
        resolvedAt: iso(-10_000),
        resolvedBy: { id: 'u-2', name: 'Pedro Soto' },
      }),
    )
    expect(screen.getByText('Pedro Soto lo dejó entrar hace 10 s')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver' })).toBeInTheDocument()
  })

  it('vencida: lo dice y deja "Ver"', () => {
    renderCard(vehicle({ status: 'expired', resolution: 'expired' }))
    expect(screen.getByText('Venció sin respuesta. El portón no se abrió.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver' })).toBeInTheDocument()
  })

  it('"Ver" de una pendiente abre el pop-up; "Ver" de una resuelta lleva a Trazabilidad', async () => {
    const user = setup()
    const first = renderCard(vehicle())
    await user.click(screen.getByRole('button', { name: 'Ver' }))
    expect(screen.getByTestId('dialog-id')).toHaveTextContent('vehicle-1')
    first.unmount()

    responseDialog.reset()
    renderCard(vehicle({ status: 'expired' }))
    await user.click(screen.getByRole('button', { name: 'Ver' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/traceability/attempt-1')
  })

  it('sin el intento en el aviso no se puede responder desde aquí', () => {
    renderCard(vehicle({ data: { plate: 'KJ**42' } }))
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })

  it('en el pop-up lleva el enlace a Trazabilidad y no el botón "Ver"', () => {
    renderCard(vehicle(), 'dialog')
    expect(screen.getByRole('button', { name: 'Ver en Trazabilidad' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver' })).not.toBeInTheDocument()
  })

  it('reconcilia en vivo con el evento del servidor: resuelto por otro, sin recargar', async () => {
    const queryClient = newClient()
    function Live() {
      const { data } = useQuery({ queryKey: notificationKeys.pending('user-1'), queryFn: () => [vehicle()], staleTime: Infinity })
      return <>{data?.map((item) => <ResponseCard key={item.id} item={item} />)}</>
    }
    renderWithProviders(<Live />, { queryClient })
    await screen.findByRole('button', { name: 'Dejar entrar' })

    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['vehicle-1'], {
        status: 'resolved',
        resolution: 'approved',
        resolvedAt: iso(0),
        resolvedBy: { id: 'u-2', name: 'Pedro Soto' },
      })
    })

    expect(await screen.findByText('Pedro Soto lo dejó entrar hace 0 s')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
  })

  it('reconcilia en vivo: vencido por el servidor', async () => {
    const queryClient = newClient()
    function Live() {
      const { data } = useQuery({ queryKey: notificationKeys.pending('user-1'), queryFn: () => [vehicle()], staleTime: Infinity })
      return <>{data?.map((item) => <ResponseCard key={item.id} item={item} />)}</>
    }
    renderWithProviders(<Live />, { queryClient })
    await screen.findByRole('button', { name: 'Dejar entrar' })

    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['vehicle-1'], { status: 'expired', resolution: 'expired', resolvedBy: null })
    })

    expect(await screen.findByText('Venció sin respuesta. El portón no se abrió.')).toBeInTheDocument()
  })
})

describe('ResponseCard: llamada del citófono', () => {
  function mockConcierge(respond: () => Promise<unknown> = () => Promise.resolve({ data: { entryRegistered: true } })) {
    apiMock.post.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve({ data: { active: true, residentResponse: 'pending' } })
      if (url.endsWith('/respond')) return respond()
      return Promise.reject(new Error(`URL inesperada: ${url}`))
    })
  }
  const respondCalls = () => apiMock.post.mock.calls.filter(([url]) => String(url).endsWith('/respond'))

  it('"Tu visita está en portería" muestra quién llama, su patente completa y la casa, con la cuenta regresiva', async () => {
    mockConcierge()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ visitorName: 'Repartidor' }) }))
    renderCard(intercom())
    const card = screen.getByRole('article', { name: 'Tu visita está en portería' })
    expect(card).toHaveTextContent('Tu visita está en portería: ¿la dejas pasar?')
    expect(card).toHaveTextContent('Repartidor')
    expect(card).toHaveTextContent('14:40')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeEnabled())
    expect(await within(card).findByRole('img', { name: 'Patente BBCD12' })).toBeInTheDocument()
    expect(card).toHaveTextContent('Unidad A-303')
    expect(apiMock.get).toHaveBeenCalledWith(expect.stringContaining('/concierge/session/session-1/request'))
  })

  it('llamada desde el QR del acceso: etiqueta y advertencia visibles antes de "Sí, que pase"', async () => {
    mockConcierge()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ channel: 'virtual-kiosk' }) }))
    renderCard(makeIntercomCall({ createdAt: iso(-120_000), expiresAt: iso(14 * 60_000 + 40_000) }, { channel: 'virtual-kiosk' }))
    const card = screen.getByRole('article', { name: 'Llamada desde el QR del acceso' })
    expect(card).toHaveTextContent('Llamada desde el QR del acceso')
    expect(card).not.toHaveTextContent('Tu visita está en portería')
    const note = within(card).getByRole('note')
    expect(note).toHaveTextContent('No confirma que la persona esté en la entrada')
    const accept = await within(card).findByRole('button', { name: 'Sí, que pase' })
    expect(note.compareDocumentPosition(accept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('segunda solicitud: la tarjeta dice que la visita insiste, con su mensaje y que es la última', async () => {
    mockConcierge()
    apiMock.get.mockImplementation(() =>
      Promise.resolve({ data: requestResponse({ attempt: 2, visitorMessage: 'Es urgente, soy la enfermera' }) }),
    )
    renderCard(intercom())
    const card = await screen.findByRole('article', { name: 'La visita insiste' })
    expect(card).toHaveTextContent('La visita insiste: ¿la dejas pasar?')
    const note = within(card).getByRole('note')
    expect(note).toHaveTextContent('Es urgente, soy la enfermera')
    expect(note).toHaveTextContent('Es la última solicitud de esta llamada.')
  })

  it('el canal también se lee del detalle de la solicitud aunque el aviso no lo traiga', async () => {
    mockConcierge()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ channel: 'virtual-kiosk' }) }))
    renderCard(intercom())
    expect(await screen.findByRole('article', { name: 'Llamada desde el QR del acceso' })).toHaveTextContent(
      'No confirma que la persona esté en la entrada',
    )
  })

  it('sin el campo channel no muestra la etiqueta ni la advertencia del QR', async () => {
    mockConcierge()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse() }))
    renderCard(intercom())
    const card = screen.getByRole('article', { name: 'Tu visita está en portería' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeEnabled())
    expect(within(card).queryByRole('note')).not.toBeInTheDocument()
    expect(card).not.toHaveTextContent('No confirma')
  })

  it('mientras carga (o si falla) conserva el nombre del aviso y la patente enmascarada', async () => {
    mockConcierge()
    apiMock.get.mockRejectedValue(new ApiError('boom', 500))
    renderCard(intercom())
    const card = screen.getByRole('article', { name: 'Tu visita está en portería' })
    expect(card).toHaveTextContent('Repartidor')
    expect(within(card).getByText('PL••90')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeEnabled())
  })

  it('si la solicitud ya no espera respuesta (awaitingResponse: false) bloquea los botones', async () => {
    mockConcierge()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ awaitingResponse: false }) }))
    renderCard(intercom())
    expect(await screen.findByText('Esta visita ya no espera respuesta.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeDisabled()
  })

  it('usa la hora del servidor: con el reloj del equipo adelantado 5 min la cuenta regresiva no se acorta', async () => {
    mockConcierge()
    // El equipo marca 5 minutos MÁS que el servidor: sin corrección, los 14:40 que quedan se verían como 9:40.
    syncServerClock(new Date(NOW.getTime() - 5 * 60_000).toISOString())
    renderCard(intercom({ expiresAt: iso(9 * 60_000 + 40_000) }))
    expect(screen.getByText('14:40')).toBeInTheDocument()
    expect(screen.queryByText('9:40')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeInTheDocument()
  })

  it('"Sí, que pase" aprueba con el flujo de siempre y la tarjeta queda resuelta', async () => {
    mockConcierge()
    const user = setup()
    const { queryClient } = renderCard(intercom())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: 'Sí, que pase' }))

    await waitFor(() => expect(respondCalls()).toHaveLength(1))
    expect(respondCalls()[0]?.[1]).toStrictEqual({ approved: true, visitId: '11111111-1111-4111-8111-111111111111' })
    expect(await screen.findByText('Dejaste pasar a la visita')).toBeInTheDocument()
    expect(cachedItem(queryClient)).toMatchObject({ status: 'resolved', resolution: 'approved', resolvedByMe: true })
  })

  it('"No la conozco" rechaza', async () => {
    mockConcierge(() => Promise.resolve({ data: { success: true } }))
    const user = setup()
    renderCard(intercom())
    await waitFor(() => expect(screen.getByRole('button', { name: 'No la conozco' })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: 'No la conozco' }))

    await waitFor(() => expect(respondCalls()[0]?.[1]).toStrictEqual({ approved: false, visitId: '11111111-1111-4111-8111-111111111111' }))
    expect(await screen.findByText('Rechazaste la visita')).toBeInTheDocument()
  })

  it('aprobada sin apertura automática: avisa que conserjería fue alertada', async () => {
    mockConcierge(() => Promise.resolve({ data: { entryRegistered: false } }))
    const user = setup()
    renderCard(intercom())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Sí, que pase' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Conserjería fue alertada')
  })

  it('con la sesión terminada, los botones quedan bloqueados y dice por qué', async () => {
    apiMock.post.mockResolvedValue({ data: { active: false, reason: 'La sesión terminó' } })
    renderCard(intercom())
    expect(await screen.findByRole('alert')).toHaveTextContent('La sesión terminó')
    expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'No la conozco' })).toBeDisabled()
  })

  it('respondida por otra persona de la familia', () => {
    mockConcierge()
    renderCard(intercom({ status: 'resolved', resolution: 'approved', resolvedAt: iso(-4000), resolvedBy: { id: 'u-3', name: 'Rosa' } }))
    expect(screen.getByText('Rosa dejó pasar a la visita hace 4 s')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sí, que pase' })).not.toBeInTheDocument()
  })

  it('con el reloj del equipo ATRASADO, un aviso vencido para el servidor se ve vencido', async () => {
    mockConcierge()
    // El servidor va 2 min adelante de este equipo: lo que vence en 90 s para el equipo ya venció.
    syncServerClock(new Date(NOW.getTime() + 2 * 60_000).toISOString())
    renderCard(intercom({ expiresAt: iso(90_000) }))
    expect(await screen.findByText('Venció sin respuesta. La visita no pudo entrar.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sí, que pase' })).not.toBeInTheDocument()
  })

  it('sin los datos de la sesión cae en la tarjeta genérica en vez de romperse', () => {
    renderCard(intercom({ data: { visitor: { name: 'X' } } }))
    expect(screen.queryByRole('button', { name: 'Sí, que pase' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Visitante en portería' })).toBeInTheDocument()
  })
})

describe('ResponseCard: otras variantes', () => {
  const guardianAlert = (data: Record<string, unknown> = {}) =>
    makeNotification({
      eventKey: 'guardian.alert',
      topic: 'security',
      title: 'Alerta del Guardián',
      message: 'El Guardián detectó una situación sospechosa en la cámara "Pasillo 2". Revísala.',
      targetPath: '/traceability/anomalies/an-1',
      data: { anomalyId: 'an-1', cameraName: 'Pasillo 2', hasSnapshot: true, ...data },
    })

  it('alerta del Guardián sin permiso para resolver: "Revisar" lleva a la alerta en Trazabilidad', async () => {
    const user = setup()
    renderCard(guardianAlert())
    const card = screen.getByRole('article', { name: 'Alerta del Guardián' })
    expect(card).toHaveTextContent('Pasillo 2')
    expect(within(card).queryByRole('button', { name: 'Falsa alarma' })).not.toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: 'Revisar' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/traceability/anomalies/an-1')
  })

  it('alerta del Guardián con foto: muestra la imagen ampliable', () => {
    renderCard(guardianAlert())
    const image = screen.getByAltText('Foto de la alerta en Pasillo 2')
    expect(image).toHaveAttribute('data-path', '/anomalies/an-1/snapshot')
    expect(image).toHaveAttribute('data-expandable', 'yes')
  })

  it('alerta del Guardián sin foto: no pide ninguna imagen', () => {
    renderCard(guardianAlert({ hasSnapshot: false }))
    expect(screen.queryByAltText('Foto de la alerta en Pasillo 2')).not.toBeInTheDocument()
  })

  it('con anomalies.resolve ofrece "Revisar" y "Falsa alarma" con el flujo de revisión de Trazabilidad', async () => {
    permissions.granted = new Set(['anomalies.resolve'])
    apiMock.patch.mockResolvedValue({ data: { id: 'an-1', status: 'false_alarm' } })
    const user = setup()
    renderCard(guardianAlert())
    const card = screen.getByRole('article', { name: 'Alerta del Guardián' })

    await user.click(within(card).getByRole('button', { name: 'Falsa alarma' }))
    expect(await screen.findByText('Marcar como falsa alarma')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Marcar falsa alarma' }))

    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledWith('/anomalies/an-1/status', { status: 'false_alarm' }))
    expect(within(card).getByRole('button', { name: 'Ver en Trazabilidad' })).toBeInTheDocument()
  })

  it('con anomalies.resolve, "Revisar" marca la alerta como revisada', async () => {
    permissions.granted = new Set(['anomalies.resolve'])
    apiMock.patch.mockResolvedValue({ data: { id: 'an-1', status: 'reviewed' } })
    const user = setup()
    renderCard(guardianAlert())

    await user.click(within(screen.getByRole('article', { name: 'Alerta del Guardián' })).getByRole('button', { name: 'Revisar' }))
    await user.click(await screen.findByRole('button', { name: 'Marcar revisada' }))

    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledWith('/anomalies/an-1/status', { status: 'reviewed' }))
  })

  it('si la alerta ya se revisó no vuelve a ofrecer las acciones', async () => {
    permissions.granted = new Set(['anomalies.resolve'])
    routeGets({ anomaly: () => ({ id: 'an-1', status: 'false_alarm' }) })
    renderCard(guardianAlert())
    expect(await screen.findByText('Esta alerta ya se revisó.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Falsa alarma' })).not.toBeInTheDocument()
  })

  it('un aviso que pide respuesta y no tiene variante propia muestra su texto, la cuenta y "Ver"', async () => {
    const user = setup()
    renderCard(
      makeNotification({
        eventKey: 'system.test',
        title: 'Aviso de prueba',
        message: 'Prueba que pide respuesta',
        urgency: 'needs-response',
        needsResponse: true,
        status: 'pending',
        createdAt: iso(-1000),
        expiresAt: iso(120_000),
        targetPath: '/notifications',
      }),
    )
    expect(screen.getByRole('heading', { name: 'Aviso de prueba' })).toBeInTheDocument()
    expect(screen.getByText('2:00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/notifications')
  })
})

describe('ResponseCard: hablar con la visita (llamada directa)', () => {
  const CALL_ID = '0f8b2c1e-5555-4555-8555-555555555555'
  const respondCalls = () => apiMock.post.mock.calls.filter(([url]) => String(url).endsWith('/respond'))

  function mockConcierge() {
    apiMock.post.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve({ data: { active: true, residentResponse: 'pending' } })
      if (url.endsWith('/respond')) return Promise.resolve({ data: { entryRegistered: true } })
      return Promise.reject(new Error(`URL inesperada: ${url}`))
    })
  }

  function fakeCall() {
    const track = { kind: 'audio', stop: vi.fn() }
    const media = { close: vi.fn(), resumePlayback: vi.fn(async () => true) }
    const api = {
      start: vi.fn(async () => ({
        sessionId: 'session-1',
        callId: CALL_ID,
        side: 'resident' as const,
        phase: 'ringing' as const,
        connectTimeoutMs: 30_000,
        maxDurationMs: 180_000,
        entranceCameras: [],
      })),
      signal: vi.fn(async () => 'v=0 answer'),
      end: vi.fn(async () => true),
    }
    residentDirectCall.reset({
      api,
      requestMicrophone: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) as unknown as MediaStream,
      connectMedia: async () => media,
      isSupported: () => true,
      now: () => Date.now(),
    })
    return { api, media }
  }

  afterEach(() => {
    residentDirectCall.reset()
  })

  it('sin canTalk no ofrece "Hablar"', async () => {
    mockConcierge()
    fakeCall()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk: false }) }))
    renderCard(intercom(), 'dialog')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sí, que pase' })).toBeEnabled())
    expect(screen.queryByRole('button', { name: 'Hablar' })).not.toBeInTheDocument()
  })

  it('"La visita pide hablar contigo" (aviso o detalle) y "Hablar" con canTalk', async () => {
    mockConcierge()
    fakeCall()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk: true }) }))
    renderCard(makeIntercomCall({ createdAt: iso(-120_000), expiresAt: iso(14 * 60_000 + 40_000) }, { visitorWantsToTalk: true }), 'dialog')
    expect(await screen.findByText('La visita pide hablar contigo')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Hablar' })).toBeEnabled()
  })

  it('en el pop-up: Hablar → en llamada con Dejar entrar, Rechazar y Colgar; Rechazar decide y deja de sonar', async () => {
    mockConcierge()
    const { api, media } = fakeCall()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk: true }) }))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderCard(intercom(), 'dialog')

    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(api.start).toHaveBeenCalledWith('session-1')
    act(() => {
      residentDirectCall.handleEvent({ sessionId: 'session-1', callId: CALL_ID, phase: 'connected', answeredByYou: true })
    })
    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    expect(within(panel).getByText('En llamada con la visita')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Dejar entrar' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Colgar' })).toBeInTheDocument()

    await user.click(within(panel).getByRole('button', { name: 'Rechazar' }))
    await waitFor(() => expect(respondCalls()).toHaveLength(1))
    expect(respondCalls()[0][1]).toEqual({ approved: false, visitId: '11111111-1111-4111-8111-111111111111' })
    expect(media.close).toHaveBeenCalled()
  })

  it('desde la lista, "Hablar" abre el pop-up para ver la llamada en grande', async () => {
    mockConcierge()
    fakeCall()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk: true }) }))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderCard(intercom({ id: 'intercom-9' }))
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(screen.getByTestId('dialog-id')).toHaveTextContent('intercom-9')
  })

  it('en el pop-up la llamada es una consola: quién llama, estado y las tres acciones en la barra', async () => {
    mockConcierge()
    fakeCall()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk: true }) }))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderCard(intercom(), 'dialog')

    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    act(() => {
      residentDirectCall.handleEvent({ sessionId: 'session-1', callId: CALL_ID, phase: 'connected', answeredByYou: true })
    })
    const panel = screen.getByRole('region', { name: 'Llamada con la visita' })
    const bar = within(panel.querySelector('footer') as HTMLElement)
    expect(bar.getByText('Ana Pérez')).toBeInTheDocument()
    expect(bar.getByText('Unidad A-303')).toBeInTheDocument()
    expect(bar.getByText('En llamada con la visita')).toBeInTheDocument()
    expect(bar.getAllByRole('button').map((button) => button.textContent)).toEqual(['Dejar entrar', 'Rechazar', 'Colgar'])
    // La tarjeta de siempre (cabecera, cuenta regresiva) cede su lugar a la consola.
    expect(screen.queryByText('Vence en')).not.toBeInTheDocument()

    await user.click(bar.getByRole('button', { name: 'Dejar entrar' }))
    await waitFor(() => expect(respondCalls()).toHaveLength(1))
    expect(respondCalls()[0][1]).toEqual({ approved: true, visitId: '11111111-1111-4111-8111-111111111111' })
  })

  it('la tarjeta de la lista no abre un segundo visor mientras la consola presenta la sesión (aunque sea otro aviso de ella)', async () => {
    mockConcierge()
    fakeCall()
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk: true }) }))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderCard(intercom({ id: 'intercom-9' }))

    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(screen.getByTestId('dialog-id')).toHaveTextContent('intercom-9')
    act(() => {
      residentDirectCall.handleEvent({ sessionId: 'session-1', callId: CALL_ID, phase: 'connected', answeredByYou: true })
    })
    // Sin consola montada, la tarjeta sigue mostrando su panel (respaldo).
    expect(screen.getByRole('region', { name: 'Llamada con la visita' })).toBeInTheDocument()

    // La consola del pop-up (de OTRO aviso de la misma sesión, `intercom-10`) declara que presenta la sesión.
    act(() => responseDialog.present('session-1'))
    expect(screen.getByRole('status')).toHaveTextContent('Llamada en curso, abierta en el aviso.')
    expect(screen.queryByRole('region', { name: 'Llamada con la visita' })).not.toBeInTheDocument()

    act(() => responseDialog.present(null))
    expect(screen.getByRole('region', { name: 'Llamada con la visita' })).toBeInTheDocument()
  })

  it('otro residente tomó la llamada: el aviso del socket la cierra y "Hablar" desaparece al refrescar', async () => {
    mockConcierge()
    fakeCall()
    let canTalk = true
    apiMock.get.mockImplementation(() => Promise.resolve({ data: requestResponse({ canTalk }) }))
    const { queryClient } = renderCard(intercom(), 'dialog')
    expect(await screen.findByRole('button', { name: 'Hablar' })).toBeInTheDocument()
    canTalk = false
    await act(async () => {
      residentDirectCall.handleEvent({ sessionId: 'session-1', callId: CALL_ID, phase: 'ringing', answeredByYou: false })
      await queryClient.invalidateQueries({ queryKey: ['concierge', 'session-request'] })
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Hablar' })).not.toBeInTheDocument())
  })
})
