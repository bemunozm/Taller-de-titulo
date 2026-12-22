import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationItem } from '@/types/notifications'
import type { DirectCallStartResponse } from '@/helpers/directCall'
import { ApiError } from '@/helpers/httpErrors'
import { notificationKeys } from '@/helpers/notificationsCache'
import { makeIntercomCall } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { DirectCallMediaOptions } from '@/services/directCallTransport'
import { residentDirectCall, type ResidentDirectCallDeps } from '@/services/residentDirectCall'
import { ResponseDialogs } from '@/components/notifications/ResponseDialogs'
import { responseDialog } from '@/components/notifications/responseDialogStore'
import { applyNotificationPatch } from '@/helpers/notificationsCache'
import { VISITOR_RESPONSE_MESSAGES } from '@/services/visitorResponse'
import { ArrivalRequestCard } from './ArrivalRequestCard'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const notificationsMock = vi.hoisted(() => ({ notifications: [] as NotificationItem[] }))
vi.mock('@/hooks/useNotifications', async () => {
  const { useQuery } = await import('@tanstack/react-query')
  const { notificationKeys } = await import('@/helpers/notificationsCache')
  return {
    usePendingResponses: () => {
      const { data } = useQuery({ queryKey: notificationKeys.pending('user-1'), queryFn: () => notificationsMock.notifications, staleTime: Infinity })
      return { items: data ?? [], isLoading: false, isError: false, refetch: vi.fn() }
    },
  }
})
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1', name: 'Ana' } }) }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))

const SESSION_ID = 'session-1'
const VISIT_ID = '11111111-1111-4111-8111-111111111111'
const CALL_ID = '0f8b2c1e-4444-4444-8444-444444444444'
const STATUS_URL = `/concierge/session/${SESSION_ID}/status`
const RESPOND_URL = `/concierge/session/${SESSION_ID}/respond`
const REQUEST_URL = `/concierge/session/${SESSION_ID}/request`

const STARTED: DirectCallStartResponse = {
  sessionId: SESSION_ID,
  callId: CALL_ID,
  side: 'resident',
  phase: 'ringing',
  connectTimeoutMs: 30_000,
  maxDurationMs: 180_000,
  entranceCameras: [],
}

function mockRequestDetail(overrides: Record<string, unknown> = {}) {
  apiMock.get.mockImplementation((url: string) =>
    url === REQUEST_URL
      ? Promise.resolve({
          data: {
            sessionId: SESSION_ID,
            visitId: VISIT_ID,
            awaitingResponse: true,
            canTalk: true,
            visitorWantsToTalk: false,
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

function mockBackend() {
  apiMock.post.mockImplementation((url: string) => {
    if (url === STATUS_URL) return Promise.resolve({ data: { active: true, residentResponse: 'pending', entryRegistered: null } })
    if (url === RESPOND_URL) return Promise.resolve({ data: { entryRegistered: true } })
    return Promise.reject(new Error(`URL inesperada: ${url}`))
  })
}

function fakeCallDeps(overrides: Partial<ResidentDirectCallDeps['api']> = {}) {
  const track = { kind: 'audio', stop: vi.fn() }
  const media = { close: vi.fn(), resumePlayback: vi.fn(async () => true) }
  const mediaOptions: DirectCallMediaOptions[] = []
  const api = {
    start: vi.fn(async () => STARTED),
    signal: vi.fn(async () => 'v=0 answer'),
    end: vi.fn(async () => true),
    ...overrides,
  }
  const deps: ResidentDirectCallDeps = {
    api,
    requestMicrophone: vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) as unknown as MediaStream),
    connectMedia: vi.fn(async (options: DirectCallMediaOptions) => {
      mediaOptions.push(options)
      return media
    }),
    isSupported: () => true,
    now: () => Date.now(),
  }
  residentDirectCall.reset(deps)
  return { api, media, mediaOptions, track, deps }
}

async function renderReady() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const result = renderWithProviders(
    <>
      <ArrivalRequestCard />
      <ResponseDialogs />
    </>,
    { queryClient },
  )
  result.queryClient.setQueryData(notificationKeys.pending('user-1'), notificationsMock.notifications)
  const accept = await screen.findByRole('button', { name: 'Dejar entrar' })
  await waitFor(() => expect(accept).toBeEnabled())
  return result
}

function emitResidentEvent(phase: 'connected' | 'ended', cause?: string, pendingDecisionMs?: number) {
  act(() => {
    residentDirectCall.handleEvent({
      sessionId: SESSION_ID,
      callId: CALL_ID,
      phase,
      answeredByYou: true,
      ...(cause ? { cause: cause as 'decided' } : {}),
      ...(pendingDecisionMs !== undefined ? { pendingDecisionMs } : {}),
    })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  responseDialog.reset()
  notificationsMock.notifications = [
    makeIntercomCall({ id: 'notif-1', createdAt: new Date(Date.now() - 60_000).toISOString() }, { visitor: { name: 'Repartidor' } }),
  ]
  mockBackend()
})

afterEach(() => {
  vi.restoreAllMocks()
  residentDirectCall.reset()
})


/** La tarjeta de Visitas (con el pop-up abierto queda detrás, fuera del árbol de accesibilidad). */
const card = () => within(document.getElementById('arrival-request-title')?.closest('section') as HTMLElement)

/** La consola de la llamada, dentro del pop-up. */
async function findConsole() {
  const dialog = await screen.findByRole('dialog')
  const panel = await within(dialog).findByRole('region', { name: 'Llamada con la visita' })
  return { dialog, panel }
}

describe('ArrivalRequestCard: Hablar con la visita (la llamada se ve en el pop-up)', () => {
  it('"Hablar" solo aparece con canTalk', async () => {
    fakeCallDeps()
    mockRequestDetail({ canTalk: false })
    await renderReady()
    expect(screen.queryByRole('button', { name: 'Hablar' })).not.toBeInTheDocument()
  })

  it('con canTalk aparece junto a Rechazar y Dejar entrar; si la visita lo pidió, lo dice', async () => {
    fakeCallDeps()
    mockRequestDetail({ visitorWantsToTalk: true })
    await renderReady()
    expect(await screen.findByRole('button', { name: 'Hablar' })).toBeEnabled()
    expect(screen.getByText('La visita pide hablar contigo')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeInTheDocument()
  })

  it('flujo feliz: Hablar abre el pop-up con la consola; Dejar entrar decide dentro de la llamada y la cuelga sola', async () => {
    const { api, media } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()

    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(api.start).toHaveBeenCalledWith(SESSION_ID)
    const { panel } = await findConsole()
    expect(within(panel).getByText('Conectando…')).toBeInTheDocument()
    // El foco pasa a la consola (el botón "Hablar" desaparece).
    await waitFor(() => expect(panel).toHaveFocus(), { timeout: 1500 })

    emitResidentEvent('connected')
    expect(within(panel).getByText('En llamada con la visita')).toBeInTheDocument()
    expect(within(panel).getByText('0:00')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
    expect(within(panel).getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(within(panel).getByRole('button', { name: 'Colgar' })).toBeEnabled()

    await user.click(within(panel).getByRole('button', { name: 'Dejar entrar' }))
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith(RESPOND_URL, { approved: true, visitId: VISIT_ID }))
    // Se deja de sonar de inmediato; el backend cierra la llamada con `decided` (sin /end del residente).
    expect(media.close).toHaveBeenCalled()
    expect(api.end).not.toHaveBeenCalled()
    // La tarjeta de Visitas muestra el resultado aunque se decidió desde el pop-up (sin prometer que el portón abrió).
    expect(await card().findByText('Dejaste pasar a la visita')).toBeInTheDocument()
  })

  it('muestra si se oye a la visita (getStats)', async () => {
    const { mediaOptions } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    await findConsole()
    emitResidentEvent('connected')
    expect(screen.getByText('Aún no llega audio de la visita.')).toBeInTheDocument()
    act(() => mediaOptions[0].onActivity?.({ remoteFlowing: true, remoteSpeaking: true, localSpeaking: false }))
    expect(screen.getByText('La visita está hablando.')).toBeInTheDocument()
  })

  it('Colgar: avisa al backend, el foco vuelve al pop-up y la solicitud sigue esperando', async () => {
    const { api } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    const { dialog, panel } = await findConsole()
    emitResidentEvent('connected')

    await user.click(within(panel).getByRole('button', { name: 'Colgar' }))
    expect(api.end).toHaveBeenCalledWith(SESSION_ID)
    // Revisión A: tras colgar, la solicitud vence pronto si no decide.
    expect(within(dialog).getByText('Colgaste. Si no decides en 2 min, la solicitud vence.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Llamada con la visita' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Sí, que pase' })).toBeEnabled()
    // El foco no se pierde en el vacío: queda dentro del pop-up.
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('la visita colgó: lo dice y deja decidir', async () => {
    fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    await findConsole()
    emitResidentEvent('connected')
    emitResidentEvent('ended', 'visitor_hangup', 120_000)
    expect(screen.getAllByText('La visita colgó. Si no decides en 2 min, la solicitud vence.').length).toBeGreaterThan(0)
  })

  it('otro residente la tomó (409 direct_call_taken): lo dice claro', async () => {
    fakeCallDeps({
      start: vi.fn(async () => {
        throw new ApiError('mensaje cualquiera', 409, null, null, false, 'direct_call_taken')
      }),
    })
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect((await screen.findAllByText('Otro residente ya está hablando con la visita.')).length).toBeGreaterThan(0)
  })

  it('el MISMO residente que ya colgó vuelve a tocar Hablar: no dice "otro residente"', async () => {
    const { api } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    const { panel } = await findConsole()
    emitResidentEvent('connected')
    await user.click(within(panel).getByRole('button', { name: 'Colgar' }))
    vi.mocked(api.start).mockRejectedValueOnce(new ApiError('x', 409, null, null, false, 'direct_call_taken'))
    // Una tarjeta vieja todavía muestra Hablar (canTalk aún no se refrescó).
    await act(async () => {
      await residentDirectCall.start(SESSION_ID)
    })
    expect((await screen.findAllByText(/Ya hablaste con esta visita/)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/Otro residente/)).not.toBeInTheDocument()
  })

  it('micrófono denegado: explica cómo permitirlo y no toma la llamada', async () => {
    const { api, deps } = fakeCallDeps()
    vi.mocked(deps.requestMicrophone).mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect((await screen.findAllByText(/Permite el micrófono para hablar con la visita/)).length).toBeGreaterThan(0)
    expect(api.start).not.toHaveBeenCalled()
  })

  it('el audio no conecta (red que bloquea): lo dice y cuelga', async () => {
    const { api, deps } = fakeCallDeps()
    vi.mocked(deps.connectMedia).mockRejectedValueOnce(new Error('udp blocked'))
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect((await screen.findAllByText(/No se pudo conectar el audio\. Puede que tu red/)).length).toBeGreaterThan(0)
    expect(api.end).toHaveBeenCalledWith(SESSION_ID)
  })

  it('el aviso "pide hablar contigo" de la misma visita no cuenta como otra persona esperando', async () => {
    fakeCallDeps()
    mockRequestDetail({ visitorWantsToTalk: true })
    notificationsMock.notifications = [
      ...notificationsMock.notifications,
      makeIntercomCall({ id: 'notif-2', createdAt: new Date().toISOString() }, { visitor: { name: 'Repartidor' }, visitorWantsToTalk: true }),
    ]
    await renderReady()
    expect(screen.getByText('La visita pide hablar contigo')).toBeInTheDocument()
    expect(screen.queryByText(/más esperando/)).not.toBeInTheDocument()
  })

  it('tope de 3 minutos: lo explica', async () => {
    fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    await findConsole()
    emitResidentEvent('connected')
    emitResidentEvent('ended', 'max_duration')
    expect(
      screen.getAllByText('Se cumplió el máximo de 3 minutos de conversación. Si no decides en 2 min, la solicitud vence.').length,
    ).toBeGreaterThan(0)
  })
})

describe('ArrivalRequestCard: una sola consola y una sola sesión de cámara por llamada', () => {
  const secondNotice = () =>
    makeIntercomCall({ id: 'notif-2', createdAt: new Date().toISOString() }, { visitor: { name: 'Repartidor' }, visitorWantsToTalk: true })

  it('"Hablar" abre el pop-up y la tarjeta solo dice que la llamada está abierta (sin panel ni visor propios)', async () => {
    fakeCallDeps({ start: vi.fn(async () => ({ ...STARTED, entranceCameras: [{ id: 'cam-1', name: 'Acceso HD' }] })) })
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    await findConsole()

    expect(screen.getByText('Llamada en curso, abierta en el aviso.')).toBeInTheDocument()
    expect(screen.getAllByRole('region', { name: 'Llamada con la visita' })).toHaveLength(1)
    expect(screen.getAllByRole('region', { name: 'Cámaras de la entrada' })).toHaveLength(1)
  })

  it('regresión B1: dos avisos de la MISMA sesión, el pop-up en el otro aviso: una sola región "Cámaras de la entrada"', async () => {
    fakeCallDeps({ start: vi.fn(async () => ({ ...STARTED, entranceCameras: [{ id: 'cam-1', name: 'Acceso HD' }] })) })
    mockRequestDetail({ visitorWantsToTalk: true })
    notificationsMock.notifications = [...notificationsMock.notifications, secondNotice()]
    await renderReady()
    // La tarjeta es del aviso original (notif-1); el pop-up se abre en el segundo (notif-2).
    await act(async () => {
      responseDialog.open('notif-2')
      await residentDirectCall.start(SESSION_ID)
    })
    const { dialog } = await findConsole()

    expect(within(dialog).getAllByRole('region', { name: 'Cámaras de la entrada' })).toHaveLength(1)
    expect(screen.getAllByRole('region', { name: 'Cámaras de la entrada' })).toHaveLength(1)
    expect(screen.getAllByRole('region', { name: 'Llamada con la visita' })).toHaveLength(1)
    expect(screen.getByText('Llamada en curso, abierta en el aviso.')).toBeInTheDocument()
  })

  it('regresión B2: decidir desde el pop-up deja el resultado en la tarjeta de Visitas y la retira', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    const { panel } = await findConsole()
    emitResidentEvent('connected')
    await user.click(within(panel).getByRole('button', { name: 'Rechazar' }))
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith(RESPOND_URL, { approved: false, visitId: VISIT_ID }))

    expect(await card().findByText('Rechazaste la visita')).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(6_500))
    expect(screen.queryByText('Hay alguien en la entrada')).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('regresión B2: si otro aviso de la misma visita se resuelve (otro dispositivo), la tarjeta lo muestra y se retira', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fakeCallDeps()
    mockRequestDetail()
    notificationsMock.notifications = [...notificationsMock.notifications, secondNotice()]
    const { queryClient } = await renderReady()
    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['notif-2'], { status: 'resolved', resolution: 'approved' })
    })
    expect(await screen.findByText('Otra persona dejó pasar a la visita')).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(6_500))
    expect(screen.queryByText('Hay alguien en la entrada')).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('regresión N1: si OTRA persona rechaza, la tarjeta dice quién y no "Rechazaste"', async () => {
    fakeCallDeps()
    mockRequestDetail()
    notificationsMock.notifications = [...notificationsMock.notifications, secondNotice()]
    const { queryClient } = await renderReady()
    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['notif-2'], {
        status: 'resolved',
        resolution: 'rejected',
        resolvedBy: { id: 'user-2', name: 'Camila Rojas' },
      })
    })
    expect(await screen.findByText('Camila Rojas rechazó la visita')).toBeInTheDocument()
    expect(screen.queryByText(/Rechazaste/)).not.toBeInTheDocument()
  })

  it('regresión N2: aprobar desde el pop-up con el portón sin abrir no dice "la visita puede entrar" en la tarjeta', async () => {
    fakeCallDeps()
    mockRequestDetail()
    apiMock.post.mockImplementation((url: string) => {
      if (url === STATUS_URL) return Promise.resolve({ data: { active: true, residentResponse: 'pending', entryRegistered: null } })
      if (url === RESPOND_URL) return Promise.resolve({ data: { entryRegistered: false } })
      return Promise.reject(new Error(`URL inesperada: ${url}`))
    })
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    const { dialog, panel } = await findConsole()
    emitResidentEvent('connected')
    await user.click(within(panel).getByRole('button', { name: 'Dejar entrar' }))
    await within(dialog).findByText(VISITOR_RESPONSE_MESSAGES.approvedNotOpened)

    expect(await card().findByText('Dejaste pasar a la visita')).toBeInTheDocument()
    expect(screen.queryByText('Listo, la visita puede entrar.')).not.toBeInTheDocument()
  })

  it('regresión N3: decidir desde otra vía actualiza la lista de visitas', async () => {
    fakeCallDeps()
    mockRequestDetail()
    notificationsMock.notifications = [...notificationsMock.notifications, secondNotice()]
    const { queryClient } = await renderReady()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['notif-2'], { status: 'resolved', resolution: 'approved' })
    })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
  })

  it('regresión N4: si el aviso resuelto sale de la lista mientras el resultado sigue a la vista, no vuelven los botones', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fakeCallDeps()
    mockRequestDetail()
    notificationsMock.notifications = [...notificationsMock.notifications, secondNotice()]
    const { queryClient } = await renderReady()
    act(() => {
      applyNotificationPatch(queryClient, 'user-1', ['notif-2'], { status: 'resolved', resolution: 'approved' })
    })
    expect(await screen.findByText('Otra persona dejó pasar a la visita')).toBeInTheDocument()

    // Otra pantalla retira los avisos resueltos de la lista (`dropSettledResponses`).
    act(() => {
      queryClient.setQueryData(notificationKeys.pending('user-1'), [])
    })
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(screen.getByText('Otra persona dejó pasar a la visita')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(screen.queryByText('Hay alguien en la entrada')).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it('un aviso resuelto ANTES (la solicitud original) no cierra la tarjeta de la solicitud que insiste', async () => {
    fakeCallDeps()
    mockRequestDetail()
    const old = makeIntercomCall({ id: 'notif-old', createdAt: new Date(Date.now() - 600_000).toISOString(), status: 'resolved', resolution: 'rejected' })
    notificationsMock.notifications = [old, ...notificationsMock.notifications]
    await renderReady()
    expect(screen.getByText('Hay alguien en la entrada')).toBeInTheDocument()
    expect(screen.queryByText(/Rechazaste/)).not.toBeInTheDocument()
  })

  it('regresión B3: con la llamada activa, "no se abrió" sigue visible en el pop-up (que no se cierra) con "Entendido"', async () => {
    fakeCallDeps()
    mockRequestDetail()
    apiMock.post.mockImplementation((url: string) => {
      if (url === STATUS_URL) return Promise.resolve({ data: { active: true, residentResponse: 'pending', entryRegistered: null } })
      if (url === RESPOND_URL) return Promise.resolve({ data: { entryRegistered: false } })
      return Promise.reject(new Error(`URL inesperada: ${url}`))
    })
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    const { dialog, panel } = await findConsole()
    emitResidentEvent('connected')
    await user.click(within(panel).getByRole('button', { name: 'Dejar entrar' }))

    expect(await within(dialog).findByText(VISITOR_RESPONSE_MESSAGES.approvedNotOpened)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Entendido' })).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 2_000)))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(screen.getByRole('dialog')).getByText(VISITOR_RESPONSE_MESSAGES.approvedNotOpened)).toBeInTheDocument()
  })

  it('carrera: si "ended" llega antes de la respuesta HTTP, los botones siguen bloqueados hasta que responda', async () => {
    fakeCallDeps()
    mockRequestDetail()
    let finish: (value: { data: { entryRegistered: boolean } }) => void = () => undefined
    apiMock.post.mockImplementation((url: string) => {
      if (url === STATUS_URL) return Promise.resolve({ data: { active: true, residentResponse: 'pending', entryRegistered: null } })
      if (url === RESPOND_URL) return new Promise((resolve) => { finish = resolve })
      return Promise.reject(new Error(`URL inesperada: ${url}`))
    })
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    const { dialog, panel } = await findConsole()
    emitResidentEvent('connected')
    await user.click(within(panel).getByRole('button', { name: 'Dejar entrar' }))
    // El socket cierra la llamada (`decided`) mientras la respuesta aún viaja.
    emitResidentEvent('ended', 'decided')

    expect(within(dialog).getByRole('button', { name: 'Abriendo…' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'No la conozco' })).toBeDisabled()
    await act(async () => finish({ data: { entryRegistered: true } }))
    await waitFor(() => expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Abriendo…' })).not.toBeInTheDocument())
  })
})
