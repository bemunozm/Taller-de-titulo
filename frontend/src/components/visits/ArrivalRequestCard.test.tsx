import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationItem } from '@/types/notifications'
import { notificationKeys } from '@/helpers/notificationsCache'
import { makeIntercomCall } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ArrivalRequestCard } from './ArrivalRequestCard'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const notificationsMock = vi.hoisted(() => ({
  notifications: [] as NotificationItem[],
}))
vi.mock('@/hooks/useNotifications', () => ({ usePendingResponses: () => ({ items: notificationsMock.notifications }) }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1', name: 'Ana' } }) }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const SESSION_ID = 'session-1'
const VISIT_ID = '11111111-1111-4111-8111-111111111111'
const STATUS_URL = `/concierge/session/${SESSION_ID}/status`
const RESPOND_URL = `/concierge/session/${SESSION_ID}/respond`

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

function arrivalNotification(
  data: Record<string, unknown> = {},
  createdAt: Date = new Date(Date.now() - 2 * 60 * 1000),
): NotificationItem {
  const { expiresAt, ...rest } = data
  return makeIntercomCall(
    {
      id: 'notif-1',
      createdAt: createdAt.toISOString(),
      ...(typeof expiresAt === 'string' ? { expiresAt } : {}),
    },
    { visitor: { name: 'Repartidor', plate: 'PL**90' }, ...rest },
  )
}

const REQUEST_URL = `/concierge/session/${SESSION_ID}/request`

function mockRequestDetail(overrides: Record<string, unknown> = {}) {
  apiMock.get.mockImplementation((url: string) =>
    url === REQUEST_URL
      ? Promise.resolve({
          data: {
            sessionId: SESSION_ID,
            visitId: VISIT_ID,
            awaitingResponse: true,
            visitorName: 'Repartidor',
            plate: 'PLHS90',
            unitIdentifier: 'A-303',
            requestedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 28 * 60_000).toISOString(),
            ...overrides,
          },
        })
      : Promise.reject(new Error(`URL inesperada: ${url}`)),
  )
}

function mockBackend(respond: () => Promise<unknown> = () => Promise.resolve({ data: { entryRegistered: true } })) {
  apiMock.post.mockImplementation((url: string) => {
    if (url === STATUS_URL) {
      return Promise.resolve({ data: { active: true, residentResponse: 'pending', entryRegistered: null } })
    }
    if (url === RESPOND_URL) {
      return respond()
    }
    return Promise.reject(new Error(`URL inesperada: ${url}`))
  })
}

function respondCalls(): unknown[][] {
  return apiMock.post.mock.calls.filter(([url]) => url === RESPOND_URL)
}

function cachedStatus(queryClient: QueryClient) {
  return queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending('user-1'))?.[0]?.status
}

async function renderReady() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const result = renderWithProviders(<ArrivalRequestCard />, { queryClient })
  result.queryClient.setQueryData(notificationKeys.pending('user-1'), notificationsMock.notifications)
  const accept = await screen.findByRole('button', { name: 'Dejar entrar' })
  await waitFor(() => expect(accept).toBeEnabled())
  return result
}

beforeEach(() => {
  vi.clearAllMocks()
  notificationsMock.notifications = [arrivalNotification()]
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ArrivalRequestCard', () => {
  describe('aviso de una solicitud nueva', () => {
    const scrollIntoView = vi.fn()

    beforeEach(() => {
      scrollIntoView.mockClear()
      Element.prototype.scrollIntoView = scrollIntoView
    })

    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      Reflect.deleteProperty(window, 'matchMedia')
    })

    function stubReducedMotion(matches: boolean) {
      window.matchMedia = vi.fn().mockReturnValue({ matches }) as unknown as typeof window.matchMedia
    }

    it('al aparecer una solicitud desplaza la vista hasta la tarjeta, con animación suave', async () => {
      mockBackend()
      stubReducedMotion(false)
      await renderReady()

      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' })
      expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole('region', { name: 'Hay alguien en la entrada' }))
    })

    it('con prefers-reduced-motion el desplazamiento es instantáneo', async () => {
      mockBackend()
      stubReducedMotion(true)
      await renderReady()

      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' })
    })

    it('no desplaza si no hay solicitudes ni al re-renderizar la misma', async () => {
      notificationsMock.notifications = []
      const { rerender } = renderWithProviders(<ArrivalRequestCard />)
      expect(scrollIntoView).not.toHaveBeenCalled()

      mockBackend()
      notificationsMock.notifications = [arrivalNotification()]
      rerender(<ArrivalRequestCard />)
      await screen.findByRole('button', { name: 'Dejar entrar' })
      rerender(<ArrivalRequestCard />)

      expect(scrollIntoView).toHaveBeenCalledTimes(1)
    })

    it('el título se anuncia como aviso asertivo y no se agrega un toast', async () => {
      mockBackend()
      await renderReady()

      expect(screen.getByRole('heading', { name: 'Hay alguien en la entrada' })).toHaveAttribute('aria-live', 'assertive')
      expect(toastMock.info).not.toHaveBeenCalled()
      expect(toastMock.success).not.toHaveBeenCalled()
    })
  })

  it('no muestra nada si no hay solicitudes pendientes', () => {
    notificationsMock.notifications = []
    const { container } = renderWithProviders(<ArrivalRequestCard />)

    expect(container).toBeEmptyDOMElement()
  })

  it('ignora las solicitudes vencidas o ya resueltas', () => {
    notificationsMock.notifications = [
      arrivalNotification({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
      { ...arrivalNotification(), id: 'notif-2', status: 'resolved' },
    ]
    const { container } = renderWithProviders(<ArrivalRequestCard />)

    expect(container).toBeEmptyDOMElement()
  })

  it('muestra quién está en la entrada, su patente completa y la casa, el tiempo restante y los dos botones', async () => {
    mockBackend()
    mockRequestDetail()
    await renderReady()

    const card = screen.getByRole('region', { name: 'Hay alguien en la entrada' })
    expect(within(card).getByText('Repartidor')).toBeInTheDocument()
    expect(await within(card).findByText('PL·HS·90')).toBeInTheDocument()
    expect(card).toHaveTextContent('dice que viene a tu casa (unidad A-303).')
    expect(card).not.toHaveTextContent('Motivo')
    expect(card).toHaveTextContent('Llegó hace 2 minutos · quedan 28 min para responder')
    expect(within(card).getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(within(card).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
  })

  describe('segunda y última solicitud (la visita insiste)', () => {
    const MESSAGE = 'Soy Pedro, el sobrino; traigo las llaves'

    it('dice que la visita insiste, muestra su mensaje y que es la última solicitud', async () => {
      notificationsMock.notifications = [arrivalNotification({ attempt: 2, visitorMessage: MESSAGE })]
      mockBackend()
      mockRequestDetail({ attempt: 2, visitorMessage: MESSAGE })
      await renderReady()

      const card = screen.getByRole('region', { name: 'La visita insiste' })
      const note = within(card).getByRole('note')
      expect(note).toHaveTextContent(MESSAGE)
      expect(note).toHaveTextContent('Es la última solicitud de esta llamada.')
      expect(within(card).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
    })

    it('el aviso basta aunque el detalle no se pueda pedir', async () => {
      notificationsMock.notifications = [arrivalNotification({ attempt: 2, visitorMessage: MESSAGE })]
      mockBackend()
      apiMock.get.mockRejectedValue(new Error('sin red'))
      await renderReady()

      expect(screen.getByRole('region', { name: 'La visita insiste' })).toHaveTextContent(MESSAGE)
    })

    it('la solicitud original no se marca como insistencia', async () => {
      mockBackend()
      mockRequestDetail({ attempt: 1, visitorMessage: 'no debería verse' })
      await renderReady()

      const card = screen.getByRole('region', { name: 'Hay alguien en la entrada' })
      expect(card).not.toHaveTextContent('insiste')
      expect(card).not.toHaveTextContent('no debería verse')
    })
  })

  describe('llamada desde el QR del acceso (kiosco virtual)', () => {
    it('con channel "virtual-kiosk" lo dice y advierte, ANTES de los botones de decisión', async () => {
      notificationsMock.notifications = [arrivalNotification({ channel: 'virtual-kiosk' })]
      mockBackend()
      mockRequestDetail({ channel: 'virtual-kiosk' })
      await renderReady()

      const card = screen.getByRole('region', { name: 'Llamada desde el QR del acceso' })
      const note = within(card).getByRole('note')
      expect(note).toHaveTextContent('No confirma que la persona esté en la entrada')
      expect(card).toHaveTextContent('Llamó hace 2 minutos')
      const accept = within(card).getByRole('button', { name: 'Dejar entrar' })
      // DOCUMENT_POSITION_FOLLOWING: el botón va después de la advertencia en el orden de lectura.
      expect(note.compareDocumentPosition(accept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('basta con que lo diga el aviso, aunque el detalle no se pueda pedir', async () => {
      notificationsMock.notifications = [arrivalNotification({ channel: 'virtual-kiosk' })]
      mockBackend()
      apiMock.get.mockRejectedValue(new Error('sin red'))
      await renderReady()

      expect(screen.getByRole('region', { name: 'Llamada desde el QR del acceso' })).toHaveTextContent(
        'No confirma que la persona esté en la entrada',
      )
    })

    it('sin el campo todo queda como siempre: ni etiqueta ni advertencia', async () => {
      mockBackend()
      mockRequestDetail()
      await renderReady()

      const card = screen.getByRole('region', { name: 'Hay alguien en la entrada' })
      expect(within(card).queryByRole('note')).not.toBeInTheDocument()
      expect(card).not.toHaveTextContent('QR')
      expect(card).not.toHaveTextContent('No confirma')
    })
  })

  it('si no se puede pedir el detalle, muestra la patente enmascarada tal cual y no la deforma', async () => {
    mockBackend()
    apiMock.get.mockRejectedValue(new Error('sin red'))
    await renderReady()

    const card = screen.getByRole('region', { name: 'Hay alguien en la entrada' })
    expect(card).toHaveTextContent('PL••90')
    expect(card).not.toHaveTextContent('PL90')
    expect(within(card).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
  })

  it('con una sola solicitud no dice que haya más esperando', async () => {
    mockBackend()
    await renderReady()

    expect(screen.queryByText(/más esperando/)).not.toBeInTheDocument()
  })

  it('con más solicitudes pendientes indica "y N más esperando" bajo el texto', async () => {
    notificationsMock.notifications = [
      arrivalNotification(),
      { ...arrivalNotification({ sessionId: 'session-2', visitor: { name: 'Otra Visita' } }), id: 'notif-2' },
      { ...arrivalNotification({ sessionId: 'session-3', visitor: { name: 'Tercera Visita' } }), id: 'notif-3' },
      // Resuelta o vencida no cuentan.
      { ...arrivalNotification({ sessionId: 'session-4' }), id: 'notif-4', status: 'resolved' },
      {
        ...arrivalNotification({ sessionId: 'session-5', expiresAt: new Date(Date.now() - 1000).toISOString() }),
        id: 'notif-5',
      },
    ]
    mockBackend()
    await renderReady()

    const card = screen.getByRole('region', { name: 'Hay alguien en la entrada' })
    expect(within(card).getByText('Repartidor')).toBeInTheDocument()
    expect(within(card).getByText('y 2 más esperando')).toBeInTheDocument()
  })

  it('sin patente ni motivo no los menciona', async () => {
    notificationsMock.notifications = [arrivalNotification({ visitor: { name: 'Ana Visitante' } })]
    mockBackend()
    await renderReady()

    const card = screen.getByRole('region', { name: 'Hay alguien en la entrada' })
    expect(card).toHaveTextContent('Ana Visitante dice que viene a tu casa.')
    expect(card).not.toHaveTextContent('en el vehículo')
    expect(card).not.toHaveTextContent('Motivo')
  })

  it('"Dejar entrar" envía { approved: true, visitId }, marca la notificación y confirma', async () => {
    mockBackend()
    const user = userEvent.setup()
    const { queryClient } = await renderReady()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() => expect(respondCalls()).toHaveLength(1))
    expect(respondCalls()[0]?.[1]).toStrictEqual({ approved: true, visitId: VISIT_ID })
    expect(await screen.findByText('Listo, la visita puede entrar.')).toBeInTheDocument()
    expect(cachedStatus(queryClient)).toBe('resolved')
    expect(toastMock.success).toHaveBeenCalledWith('Visita aprobada. El acceso quedó habilitado.')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] })
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
  })

  it('"Rechazar" envía { approved: false, visitId } y lo confirma', async () => {
    mockBackend(() => Promise.resolve({ data: { success: true } }))
    const user = userEvent.setup()
    await renderReady()

    await user.click(screen.getByRole('button', { name: 'Rechazar' }))

    await waitFor(() => expect(respondCalls()).toHaveLength(1))
    expect(respondCalls()[0]?.[1]).toStrictEqual({ approved: false, visitId: VISIT_ID })
    expect(await screen.findByText('Rechazaste la solicitud.')).toBeInTheDocument()
    expect(toastMock.info).toHaveBeenCalledWith('Visita rechazada.')
  })

  it('enviando: el botón pulsado muestra "Abriendo…" y el otro queda bloqueado', async () => {
    let finish: (value: unknown) => void = () => undefined
    mockBackend(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const user = userEvent.setup()
    await renderReady()

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    const opening = await screen.findByRole('button', { name: 'Abriendo…' })
    expect(opening).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Rechazando…' })).not.toBeInTheDocument()

    await act(async () => {
      finish({ data: { entryRegistered: true } })
    })
    expect(await screen.findByText('Listo, la visita puede entrar.')).toBeInTheDocument()
  })

  it('enviando un rechazo: "Rechazando…" y el otro botón bloqueado', async () => {
    let finish: (value: unknown) => void = () => undefined
    mockBackend(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const user = userEvent.setup()
    await renderReady()

    await user.click(screen.getByRole('button', { name: 'Rechazar' }))

    expect(await screen.findByRole('button', { name: 'Rechazando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Abriendo…' })).not.toBeInTheDocument()

    await act(async () => {
      finish({ data: { success: true } })
    })
    await screen.findByText('Rechazaste la solicitud.')
  })

  it('aprobada sin apertura automática: avisa con una alerta y espera "Entendido"', async () => {
    mockBackend(() => Promise.resolve({ data: { entryRegistered: false } }))
    const user = userEvent.setup()
    await renderReady()

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Conserjería fue alertada')
    expect(toastMock.success).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Entendido' }))
    expect(screen.queryByRole('region', { name: 'Hay alguien en la entrada' })).not.toBeInTheDocument()
  })

  it('ya respondida (409): lo dice, quita los botones y no ofrece reintentar', async () => {
    mockBackend(() => Promise.reject(httpError(409, { statusCode: 409, message: 'Conflict' })))
    const user = userEvent.setup()
    const { queryClient } = await renderReady()

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('La solicitud ya fue respondida o expiró.')
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rechazar' })).not.toBeInTheDocument()
    expect(cachedStatus(queryClient)).toBe('resolved')
  })

  it('un error que se puede reintentar deja los botones activos', async () => {
    mockBackend(() => Promise.reject(httpError(500, { message: 'Error interno' })))
    const user = userEvent.setup()
    await renderReady()

    await user.click(screen.getByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Error interno')
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
  })

  it('sin sesión activa los botones quedan bloqueados', async () => {
    apiMock.post.mockImplementation((url: string) =>
      url === STATUS_URL
        ? Promise.resolve({ data: { active: false, reason: 'La sesión terminó' } })
        : Promise.reject(new Error('no debe responder')),
    )
    renderWithProviders(<ArrivalRequestCard />)

    expect(await screen.findByRole('alert')).toHaveTextContent('La sesión terminó')
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })

  it('vencida mientras se mira: lo dice y quita los botones', async () => {
    mockBackend()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    notificationsMock.notifications = [
      arrivalNotification({ expiresAt: new Date(Date.now() + 20_000).toISOString() }),
    ]
    renderWithProviders(<ArrivalRequestCard />)
    await screen.findByRole('button', { name: 'Dejar entrar' })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000)
    })

    expect(screen.getByText(/La solicitud venció/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
  })

  it('el resultado se retira solo unos segundos después', async () => {
    mockBackend()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderWithProviders(<ArrivalRequestCard />)
    const accept = await screen.findByRole('button', { name: 'Dejar entrar' })
    await waitFor(() => expect(accept).toBeEnabled())

    await act(async () => {
      accept.click()
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(screen.getByText('Listo, la visita puede entrar.')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500)
    })

    expect(screen.queryByRole('region', { name: 'Hay alguien en la entrada' })).not.toBeInTheDocument()
  })
})
