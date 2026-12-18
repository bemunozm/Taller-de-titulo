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
import { ArrivalRequestCard } from './ArrivalRequestCard'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const notificationsMock = vi.hoisted(() => ({ notifications: [] as NotificationItem[] }))
vi.mock('@/hooks/useNotifications', () => ({ usePendingResponses: () => ({ items: notificationsMock.notifications }) }))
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
  const result = renderWithProviders(<ArrivalRequestCard />, { queryClient })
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
  notificationsMock.notifications = [
    makeIntercomCall({ id: 'notif-1', createdAt: new Date(Date.now() - 60_000).toISOString() }, { visitor: { name: 'Repartidor' } }),
  ]
  mockBackend()
})

afterEach(() => {
  residentDirectCall.reset()
})

describe('ArrivalRequestCard: Hablar con la visita', () => {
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

  it('flujo feliz: Hablar → conectando → en llamada; Dejar entrar decide dentro de la llamada y la cuelga sola', async () => {
    const { api, media } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()

    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(api.start).toHaveBeenCalledWith(SESSION_ID)
    const panel = await screen.findByRole('region', { name: 'Llamada con la visita' })
    expect(within(panel).getByText('Conectando…')).toBeInTheDocument()

    emitResidentEvent('connected')
    expect(within(panel).getByText('En llamada con la visita')).toBeInTheDocument()
    expect(within(panel).getByText('0:00')).toBeInTheDocument()
    // Las tres decisiones siempre a mano.
    expect(within(panel).getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
    expect(within(panel).getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(within(panel).getByRole('button', { name: 'Colgar' })).toBeEnabled()

    await user.click(within(panel).getByRole('button', { name: 'Dejar entrar' }))
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith(RESPOND_URL, { approved: true, visitId: VISIT_ID }))
    // Se deja de sonar de inmediato; el backend cierra la llamada con `decided` (sin /end del residente).
    expect(media.close).toHaveBeenCalled()
    expect(api.end).not.toHaveBeenCalled()
    expect(await screen.findByText('Listo, la visita puede entrar.')).toBeInTheDocument()
  })

  it('muestra si se oye a la visita (getStats)', async () => {
    const { mediaOptions } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    emitResidentEvent('connected')
    expect(screen.getByText('Aún no llega audio de la visita.')).toBeInTheDocument()
    act(() => mediaOptions[0].onActivity?.({ remoteFlowing: true, remoteSpeaking: true, localSpeaking: false }))
    expect(screen.getByText('La visita está hablando.')).toBeInTheDocument()
  })

  it('Colgar: avisa al backend y la solicitud sigue esperando (vuelven Rechazar / Dejar entrar)', async () => {
    const { api } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    emitResidentEvent('connected')

    await user.click(screen.getByRole('button', { name: 'Colgar' }))
    expect(api.end).toHaveBeenCalledWith(SESSION_ID)
    // Revisión A: tras colgar, la solicitud vence pronto si no decide.
    expect(screen.getByText('Colgaste. Si no decides en 2 min, la solicitud vence.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Llamada con la visita' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
  })

  it('la visita colgó: lo dice y deja decidir', async () => {
    fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    emitResidentEvent('connected')
    emitResidentEvent('ended', 'visitor_hangup', 120_000)
    expect(screen.getByText('La visita colgó. Si no decides en 2 min, la solicitud vence.')).toBeInTheDocument()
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
    expect(await screen.findByText('Otro residente ya está hablando con la visita.')).toBeInTheDocument()
  })

  it('el MISMO residente que ya colgó vuelve a tocar Hablar: no dice "otro residente"', async () => {
    const { api } = fakeCallDeps()
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    emitResidentEvent('connected')
    await user.click(screen.getByRole('button', { name: 'Colgar' }))
    vi.mocked(api.start).mockRejectedValueOnce(new ApiError('x', 409, null, null, false, 'direct_call_taken'))
    // Una tarjeta vieja todavía muestra Hablar (canTalk aún no se refrescó).
    await act(async () => {
      await residentDirectCall.start(SESSION_ID)
    })
    expect(await screen.findByText(/Ya hablaste con esta visita/)).toBeInTheDocument()
    expect(screen.queryByText(/Otro residente/)).not.toBeInTheDocument()
  })

  it('micrófono denegado: explica cómo permitirlo y no toma la llamada', async () => {
    const { api, deps } = fakeCallDeps()
    vi.mocked(deps.requestMicrophone).mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(await screen.findByText(/Permite el micrófono para hablar con la visita/)).toBeInTheDocument()
    expect(api.start).not.toHaveBeenCalled()
  })

  it('el audio no conecta (red que bloquea): lo dice y cuelga', async () => {
    const { api, deps } = fakeCallDeps()
    vi.mocked(deps.connectMedia).mockRejectedValueOnce(new Error('udp blocked'))
    mockRequestDetail()
    const user = userEvent.setup()
    await renderReady()
    await user.click(await screen.findByRole('button', { name: 'Hablar' }))
    expect(await screen.findByText(/No se pudo conectar el audio\. Puede que tu red/)).toBeInTheDocument()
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
    emitResidentEvent('connected')
    emitResidentEvent('ended', 'max_duration')
    expect(screen.getByText('Se cumplió el máximo de 3 minutos de conversación. Si no decides en 2 min, la solicitud vence.')).toBeInTheDocument()
  })
})
