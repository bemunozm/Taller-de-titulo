import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { kioskCredentialStore } from '@/services/kioskCredentialStore'
import { kioskEndSessionQueue, KIOSK_END_QUEUE_RETRY_MS } from '@/services/kioskEndSessionQueue'
import { RATE_LIMIT_MESSAGE } from '@/helpers/httpErrors'
import {
  KIOSK_CALL_ENDED_IDLE_MS,
  KIOSK_CALL_MAX_MARGIN_MS,
  KIOSK_CALL_OFFLINE_GRACE_MS,
  KIOSK_CONNECTION_LOST_NOTICE_MS,
  KIOSK_END_CALL_CONFIRM_MS,
  KIOSK_IDLE_RESET_MS,
  KIOSK_SESSION_CLOSED_GRACE_MS,
  KIOSK_TRANSCRIPT_TURN_GAP_MS,
  KIOSK_TRANSPORT_ERROR_GRACE_MS,
  KIOSK_WATCHDOG_MS,
} from '@/helpers/kioskTimings'
import { getKioskPrivacyNotice, getKioskPrivacyNoticeParts } from '@/helpers/kioskPrivacyNotice'
import { KIOSK_SCREENSAVER_AFTER_MS } from '@/components/concierge/KioskScreensaver'
import { KIOSK_PING_FAILURES_BEFORE_DOWN, KIOSK_PING_INTERVAL_MS, KIOSK_PING_RECHECK_MS, KIOSK_PING_RECOVERY_MS } from '@/hooks/kiosk/useKioskConnectivity'
import { KIOSK_QR_RESULT_MS, KIOSK_QR_SCAN_TIMEOUT_MS } from '@/hooks/kiosk/useKioskQrRedeem'
import type { LiveVoiceCallbacks, LiveVoiceOptions } from '@/services/liveVoiceTransport'
import { DigitalConciergeView, KIOSK_DIRECT_CALL_STATUS_POLL_MS } from './DigitalConciergeView'

interface VoiceSessionInfo {
  sessionId: string
  sdpAnswer: string
  maxCallSeconds: number
}

interface FakeVoiceConnection {
  session: VoiceSessionInfo
  close: ReturnType<typeof vi.fn>
  muteOutgoing: ReturnType<typeof vi.fn>
}

// Transporte WebRTC falso: registra las opciones (callbacks) y las conexiones abiertas.
const voice = vi.hoisted(() => ({
  options: [] as Array<{
    negotiate: (sdpOffer: string) => Promise<unknown>
    callbacks: Record<string, (...args: unknown[]) => void>
    startTimeoutMs?: number
    signal?: AbortSignal
  }>,
  connections: [] as FakeVoiceConnection[],
  /** Si está definido, `connectLiveVoice` falla con este error tras negociar. */
  connectError: null as Error | null,
  /** Si es true, `connectLiveVoice` negocia pero nunca llega a `session.started`. */
  startHangs: false,
}))
vi.mock('@/services/liveVoiceTransport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/liveVoiceTransport')>()
  return {
    ...actual,
    connectLiveVoice: vi.fn(async (options: LiveVoiceOptions<VoiceSessionInfo>) => {
      voice.options.push({
        negotiate: options.negotiate as (sdpOffer: string) => Promise<unknown>,
        callbacks: options.callbacks as unknown as Record<string, (...args: unknown[]) => void>,
        startTimeoutMs: options.startTimeoutMs,
        signal: options.signal,
      })
      const session = await options.negotiate('offer-sdp')
      if (voice.connectError) {
        throw voice.connectError
      }
      if (voice.startHangs) {
        await new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(new Error('Conexión de voz cancelada')))
        })
      }
      const connection: FakeVoiceConnection = { session, close: vi.fn(), muteOutgoing: vi.fn() }
      voice.connections.push(connection)
      return connection
    }),
  }
})

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(payload: unknown) => void>>()
  return {
    handlers,
    connect: vi.fn(),
    disconnect: vi.fn(),
    getSocketId: vi.fn(() => 'hub-socket-1'),
    on: vi.fn((event: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(event) ?? new Set()
      set.add(handler)
      handlers.set(event, set)
      return () => {
        set.delete(handler)
      }
    }),
  }
})
vi.mock('@/services/KioskSocketService', () => ({ kioskSocket: socketMock }))

const CREDENTIAL = { hubId: 'hub-kiosk-1', hubSecret: 'kiosk-secret' }
/** En pantalla el hubId va enmascarado: solo sus últimos 4 caracteres. */
const DEVICE_LABEL = 'Dispositivo ••••sk-1'
const SESSION_ID = 'session-42'
const MAX_CALL_SECONDS = 300

interface RequestConfig {
  url?: string
  data?: unknown
}

/** Backend falso del kiosko. */
interface BackendOptions {
  /** Reemplaza la respuesta de `POST /concierge/voice/sessions` (p. ej. un 409 o una promesa pendiente). */
  voiceStart?: () => Promise<unknown>
  /** Duración máxima que informa el backend (por defecto 300 s). */
  maxCallSeconds?: number
  /** `data` de una tool por nombre, tal como la emite el backend en `tool_result`. */
  toolData?: Record<string, unknown>
  /** Respuesta de `GET /concierge/device` (el latido de conectividad); puede rechazar. */
  device?: () => Promise<unknown>
  /** Respuesta de `/voice/sessions/:id/end`; puede rechazar. */
  end?: () => Promise<unknown>
  /** Respuesta de `/concierge/qr/redeem`; puede rechazar. */
  redeem?: (data: unknown) => Promise<unknown>
}

let currentToolData: Record<string, unknown> = {}

function mockBackend({
  voiceStart,
  maxCallSeconds = MAX_CALL_SECONDS,
  toolData = {},
  device,
  end,
  redeem,
}: BackendOptions = {}) {
  currentToolData = {
    notificar_residente: { notificado: true, mensaje: 'ok' },
    ...toolData,
  }
  apiMock.request.mockImplementation(async ({ url = '', data }: RequestConfig) => {
    if (url === '/concierge/device') {
      return device ? device() : { data: { hubId: CREDENTIAL.hubId, type: 'web-kiosk', organizationId: 'org-1' } }
    }
    if (url === '/concierge/qr/redeem') {
      return redeem ? redeem(data) : { data: { status: 'granted', access: 'pedestrian', doorOpened: true } }
    }
    if (url === '/concierge/voice/sessions') {
      return voiceStart
        ? voiceStart()
        : { data: { sessionId: SESSION_ID, sdpAnswer: 'answer-sdp', maxCallSeconds } }
    }
    if (url.startsWith('/concierge/voice/sessions/') && url.endsWith('/end')) {
      return end ? end() : { data: undefined, status: 204 }
    }
    throw new Error(`URL inesperada: ${url}`)
  })
}

function requestsTo(suffix: string): RequestConfig[] {
  return apiMock.request.mock.calls
    .map(([config]) => config as RequestConfig)
    .filter((config) => (config.url ?? '').endsWith(suffix))
}

const END_URL = `/concierge/voice/sessions/${SESSION_ID}/end`

/** Motivos (`data.reason`) con los que se llamó a `/end`. */
function endReasons(): unknown[] {
  return requestsTo('/end').map((config) => (config.data as { reason?: unknown } | undefined)?.reason)
}

/** Avanza el reloj falso y vacía las promesas pendientes dentro de `act`. */
async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve()
    }
  })
}

/** Marca la casa 1 y pulsa "Llamar": queda en el aviso de privacidad (sin render). */
function pressCall(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Número 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Llamar' }))
}

/** Cuelga como el visitante: "Terminar llamada" pide confirmar y "Sí, terminar" cuelga. */
function hangUp(): void {
  fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Sí, terminar' }))
}

/** Marca la casa 1, pulsa "Llamar", acepta el aviso con "Continuar" y deja correr la conexión (sin render). */
async function dialHouse(): Promise<void> {
  pressCall()
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
  await flush()
  await flush()
}

function getUserMediaMock(): ReturnType<typeof vi.fn> {
  return navigator.mediaDevices.getUserMedia as unknown as ReturnType<typeof vi.fn>
}

/** Marca la casa 1, inicia la llamada y espera a que la voz conecte. */
async function startCall(): Promise<FakeVoiceConnection> {
  render(<DigitalConciergeView />)
  await dialHouse()
  const connection = voice.connections[0]
  expect(connection).toBeDefined()
  return connection
}

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: {} }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

/** Emite un evento `concierge:voice_event` por el socket del kiosko. */
function emitVoiceEvent(payload: Record<string, unknown>): void {
  act(() => {
    socketMock.handlers.get('concierge:voice_event')?.forEach((handler) => handler({ sessionId: SESSION_ID, ...payload }))
  })
}

/** El backend ejecutó una tool: llega `tool_result` con el mismo JSON que devolvía execute-tool. */
function runTool(name: string): void {
  emitVoiceEvent({ type: 'tool_result', tool: name, result: { success: true, data: currentToolData[name] ?? {} } })
}

function emitCallEnded(reason: 'finalized' | 'timeout' | 'closed' | 'error'): void {
  emitVoiceEvent({ type: 'call_ended', reason })
}

/** Respuesta del residente por `visitor:response:<id>` (solo se muestra). */
function emitResidentResponse(payload: Record<string, unknown>): void {
  act(() => {
    socketMock.handlers.get(`visitor:response:${SESSION_ID}`)?.forEach((handler) => handler({ sessionId: SESSION_ID, ...payload }))
  })
}

function voiceCallbacks(): LiveVoiceCallbacks {
  return voice.options[0].callbacks as unknown as LiveVoiceCallbacks
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  kioskEndSessionQueue.clear()
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  voice.options.length = 0
  voice.connections.length = 0
  voice.connectError = null
  voice.startHangs = false
  socketMock.handlers.clear()
  window.localStorage.clear()
  kioskCredentialStore.clear()
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  })
})

afterEach(() => {
  kioskEndSessionQueue.clear()
  vi.useRealTimers()
})

describe('DigitalConciergeView: emparejamiento', () => {
  it('sin credencial muestra el emparejamiento y no abre socket', () => {
    render(<DigitalConciergeView />)

    expect(screen.getByRole('heading', { name: 'Emparejar este kiosko' })).toBeInTheDocument()
    expect(socketMock.connect).not.toHaveBeenCalled()
  })

  it('emparejado: muestra el teclado, conecta el socket y no ofrece "desemparejar" a la vista', () => {
    kioskCredentialStore.save(CREDENTIAL)

    render(<DigitalConciergeView />)

    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
    expect(socketMock.connect).toHaveBeenCalledWith(CREDENTIAL)
    expect(screen.queryByRole('button', { name: /desemparejar/i })).not.toBeInTheDocument()
  })

  it('un 401 (credencial borrada) vuelve al emparejamiento y desconecta el socket', () => {
    kioskCredentialStore.save(CREDENTIAL)
    render(<DigitalConciergeView />)

    act(() => {
      kioskCredentialStore.clear('unauthorized')
    })

    expect(screen.getByRole('heading', { name: 'Emparejar este kiosko' })).toBeInTheDocument()
    expect(screen.getByText(/El servidor rechazó la credencial guardada/)).toBeInTheDocument()
    expect(socketMock.disconnect).toHaveBeenCalled()
  })
})

describe('DigitalConciergeView: desemparejar (gesto de operador + secret)', () => {
  function pressDeviceId(ms: number): void {
    const deviceId = screen.getByText(DEVICE_LABEL)
    fireEvent.pointerDown(deviceId)
    act(() => {
      vi.advanceTimersByTime(ms)
    })
    fireEvent.pointerUp(deviceId)
  }

  it('el identificador evita que el navegador cancele el gesto (touch-action/user-select: none)', () => {
    kioskCredentialStore.save(CREDENTIAL)
    render(<DigitalConciergeView />)

    expect(screen.getByText(DEVICE_LABEL)).toHaveClass('touch-none', 'select-none')
  })

  it('la pantalla muestra el hubId enmascarado, nunca completo', () => {
    kioskCredentialStore.save(CREDENTIAL)
    render(<DigitalConciergeView />)

    expect(screen.getByText(DEVICE_LABEL)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(CREDENTIAL.hubId)
  })

  it('el panel abierto se cierra al empezar una llamada y no reaparece al volver al teclado', async () => {
    kioskCredentialStore.save(CREDENTIAL)
    mockBackend({ voiceStart: () => Promise.reject(httpError(429)) })
    render(<DigitalConciergeView />)

    pressDeviceId(3_000)
    expect(screen.getByRole('heading', { name: 'Desemparejar este kiosko' })).toBeInTheDocument()

    await dialHouse()
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar Casa' }))

    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Desemparejar este kiosko' })).not.toBeInTheDocument()
  })

  it('una pulsación corta no abre nada', () => {
    kioskCredentialStore.save(CREDENTIAL)
    render(<DigitalConciergeView />)

    pressDeviceId(2_999)

    expect(screen.queryByRole('heading', { name: 'Desemparejar este kiosko' })).not.toBeInTheDocument()
  })

  it('pulsación larga (3 s) + secret incorrecto: no desempareja', () => {
    kioskCredentialStore.save(CREDENTIAL)
    render(<DigitalConciergeView />)

    pressDeviceId(3_000)
    expect(screen.getByRole('heading', { name: 'Desemparejar este kiosko' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Secreto actual del dispositivo'), { target: { value: 'otro-secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Desemparejar' }))

    expect(screen.getByRole('alert')).toHaveTextContent('El secreto no coincide')
    expect(kioskCredentialStore.get()).toEqual(CREDENTIAL)
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
  })

  it('pulsación larga (3 s) + secret correcto: borra la credencial, vuelve al emparejamiento y desconecta', () => {
    kioskCredentialStore.save(CREDENTIAL)
    render(<DigitalConciergeView />)

    pressDeviceId(3_000)
    fireEvent.change(screen.getByLabelText('Secreto actual del dispositivo'), {
      target: { value: CREDENTIAL.hubSecret },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Desemparejar' }))

    expect(kioskCredentialStore.get()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Emparejar este kiosko' })).toBeInTheDocument()
    expect(socketMock.disconnect).toHaveBeenCalled()
  })
})

describe('DigitalConciergeView: marcar la casa', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('al marcar la casa muestra el aviso (§5.2) y NO pide el micrófono ni crea sesión', async () => {
    mockBackend()
    render(<DigitalConciergeView />)

    pressCall()
    await flush()

    const notice = screen.getByRole('region', { name: 'Antes de hablar con Sofía' })
    // Texto de 06-avisos-y-carteles.md §C.1: asistente de IA, voz en tiempo real sin guardar audio, datos y plazo, responsable.
    const parts = getKioskPrivacyNoticeParts()
    expect(parts).toHaveLength(4)
    for (const part of parts) {
      expect(notice).toHaveTextContent(part)
    }
    expect(notice).toHaveTextContent('asistente de inteligencia artificial, no una persona')
    expect(notice).toHaveTextContent('OpenAI')
    expect(notice).toHaveTextContent('El audio no se guarda')
    expect(notice).toHaveTextContent('90 días')
    expect(notice).toHaveTextContent('Responsable:')
    expect(within(notice).getAllByRole('listitem')).toHaveLength(4)
    expect(notice).toHaveAccessibleDescription(getKioskPrivacyNotice())
    // QR con la URL absoluta de la política + URL corta legible.
    expect(within(notice).getByRole('img', { name: 'Código QR del aviso de privacidad' })).toBeInTheDocument()
    expect(notice).toHaveTextContent(`${window.location.host}/privacy-policy`)
    expect(screen.getByRole('heading', { name: 'Antes de hablar con Sofía' })).toHaveFocus()

    expect(getUserMediaMock()).not.toHaveBeenCalled()
    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(0)
    expect(screen.queryByRole('heading', { name: 'Marcar Casa/Departamento' })).not.toBeInTheDocument()
  })

  it('Cancelar vuelve al teclado sin pedir el micrófono ni crear sesión', async () => {
    mockBackend()
    render(<DigitalConciergeView />)

    pressCall()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await flush()

    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Antes de hablar con Sofía' })).not.toBeInTheDocument()
    expect(getUserMediaMock()).not.toHaveBeenCalled()
    expect(apiMock.request).not.toHaveBeenCalled()
    expect(voice.connections).toHaveLength(0)
  })

  it('Escape equivale a Cancelar', async () => {
    mockBackend()
    render(<DigitalConciergeView />)

    pressCall()
    fireEvent.keyDown(document, { key: 'Escape' })
    await flush()

    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
    expect(getUserMediaMock()).not.toHaveBeenCalled()
    expect(apiMock.request).not.toHaveBeenCalled()
  })

  it('Continuar pide el micrófono y recién ahí crea la sesión de voz', async () => {
    mockBackend()
    render(<DigitalConciergeView />)

    pressCall()
    expect(getUserMediaMock()).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await flush()
    await flush()

    expect(getUserMediaMock()).toHaveBeenCalledTimes(1)
    expect(getUserMediaMock()).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(1)
    expect(voice.connections[0]).toBeDefined()
    expect(screen.queryByRole('region', { name: 'Antes de hablar con Sofía' })).not.toBeInTheDocument()
  })

  it('micrófono denegado al marcar: vuelve al teclado con el error y sin sesión', async () => {
    mockBackend()
    getUserMediaMock().mockRejectedValueOnce(new Error('NotAllowedError'))
    render(<DigitalConciergeView />)

    await dialHouse()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo acceder al micrófono')
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
    expect(apiMock.request).not.toHaveBeenCalled()
    expect(voice.connections).toHaveLength(0)
  })

  it('mientras el navegador pide el permiso no se crea la sesión; al concederlo, sí', async () => {
    mockBackend()
    let grantMicrophone: (stream: unknown) => void = () => undefined
    getUserMediaMock().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          grantMicrophone = resolve
        }),
    )
    render(<DigitalConciergeView />)

    pressCall()
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await flush()
    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(0)

    grantMicrophone({ getTracks: () => [] })
    await flush()
    await flush()

    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(1)
  })

})

describe('DigitalConciergeView: pantallas fijas (sin scroll)', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('el inicio no tiene footer: caminos, teclado, el enlace de privacidad y el identificador del dispositivo', () => {
    const { container } = render(<DigitalConciergeView />)

    // El aviso es un enlace no bloqueante: el diálogo solo existe una vez abierto.
    const privacy = screen.getByRole('button', { name: 'Ver aviso de privacidad' })
    expect(privacy).toHaveClass('min-h-11')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '¿Cómo desea ingresar?' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Número 5' })).toBeInTheDocument()
    expect(screen.getByText(DEVICE_LABEL)).toBeInTheDocument()

    // Raíz del kiosko: altura de viewport dinámico y sin scroll de página.
    expect(container.firstElementChild).toHaveClass('h-dvh', 'overflow-hidden')
    expect(container.firstElementChild).not.toHaveClass('overflow-y-auto')
  })

  it('"Cancelar mientras el navegador pide el permiso" no abre la sesión', async () => {
    mockBackend()
    let grantMicrophone: (stream: unknown) => void = () => undefined
    getUserMediaMock().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          grantMicrophone = resolve
        }),
    )
    render(<DigitalConciergeView />)

    pressCall()
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await flush()
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()

    grantMicrophone({ getTracks: () => [] })
    await flush()
    await flush()

    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(0)
    expect(voice.connections).toHaveLength(0)
  })

  it('a los 60 s sin tocar el aviso de privacidad, cancela: vuelve al teclado y limpia la casa marcada', async () => {
    render(<DigitalConciergeView />)
    pressCall()
    expect(screen.getByRole('region', { name: 'Antes de hablar con Sofía' })).toBeInTheDocument()

    await flush(KIOSK_IDLE_RESET_MS)

    expect(screen.queryByRole('region', { name: 'Antes de hablar con Sofía' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
    expect(getUserMediaMock()).not.toHaveBeenCalled()
    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(0)
  })

  it('"Ver aviso de privacidad" del aviso previo abre la política dentro del kiosko, sin enlaces que saquen de la pantalla', async () => {
    // El texto carga bajo demanda (import dinámico): se precarga para que, con timers falsos, resuelva con microtareas.
    await import('@/components/privacy/PrivacyPolicyEmbedded')
    mockBackend()
    render(<DigitalConciergeView />)

    pressCall()
    fireEvent.click(screen.getByRole('button', { name: 'Ver aviso de privacidad' }))
    await flush()

    const dialog = screen.getByRole('dialog', { name: 'Aviso de privacidad' })
    expect(within(dialog).getByRole('heading', { level: 3, name: /Destinatarios y encargados/ })).toBeInTheDocument()
    expect(within(dialog).queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent('OpenAI')
    expect(dialog).not.toHaveTextContent('Nota para revisión legal')
    expect(within(dialog).queryAllByRole('link')).toHaveLength(0)

    // Con la política abierta, Escape cierra el diálogo y no cancela el aviso.
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
    await flush(500)
    expect(screen.queryByRole('dialog', { name: 'Aviso de privacidad' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Antes de hablar con Sofía' })).toBeInTheDocument()
    expect(getUserMediaMock()).not.toHaveBeenCalled()
  })

  it('el teclado también enlaza el aviso de privacidad (y "Cerrar" vuelve al teclado)', async () => {
    // El texto carga bajo demanda (import dinámico): se precarga para que, con timers falsos, resuelva con microtareas.
    await import('@/components/privacy/PrivacyPolicyEmbedded')
    render(<DigitalConciergeView />)

    fireEvent.click(screen.getByRole('button', { name: 'Ver aviso de privacidad' }))
    await flush()

    const dialog = screen.getByRole('dialog', { name: 'Aviso de privacidad' })
    // El mismo .md de la página pública, con los encabezados un nivel más abajo y sin enlaces.
    expect(within(dialog).getByRole('heading', { level: 3, name: /Destinatarios y encargados/ })).toBeInTheDocument()
    expect(within(dialog).queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent('OpenAI')
    expect(dialog).not.toHaveTextContent('Nota para revisión legal')
    expect(within(dialog).queryAllByRole('link')).toHaveLength(0)
    // Abrirla no inicia nada: ni micrófono ni sesión.
    expect(getUserMediaMock()).not.toHaveBeenCalled()
    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }))
    await flush(500)
    expect(screen.queryByRole('dialog', { name: 'Aviso de privacidad' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
  })

  it('Escape cierra el aviso de privacidad y vuelve al teclado', async () => {
    await import('@/components/privacy/PrivacyPolicyEmbedded')
    render(<DigitalConciergeView />)

    fireEvent.click(screen.getByRole('button', { name: 'Ver aviso de privacidad' }))
    await flush()
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
    await flush(500)

    expect(screen.queryByRole('dialog', { name: 'Aviso de privacidad' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Número 5' })).toBeInTheDocument()
  })

  it('el reinicio también cierra la política abierta (y no reaparece)', async () => {
    await import('@/components/privacy/PrivacyPolicyEmbedded')
    render(<DigitalConciergeView />)

    fireEvent.click(screen.getByRole('button', { name: 'Ver aviso de privacidad' }))
    await flush()
    expect(screen.getByRole('dialog', { name: 'Aviso de privacidad' })).toBeInTheDocument()

    await flush(KIOSK_IDLE_RESET_MS)
    await flush(500)

    expect(screen.queryByRole('dialog', { name: 'Aviso de privacidad' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
  })

  it('durante la llamada el enlace de privacidad no está (solo en el inicio)', async () => {
    mockBackend()
    await startCall()

    expect(screen.queryByRole('button', { name: 'Ver aviso de privacidad' })).not.toBeInTheDocument()
    expect(requestsTo('/concierge/voice/sessions')).toHaveLength(1)
  })

  it('"Cambiar Casa" tras una llamada ya terminada no llama a /end de nuevo', async () => {
    mockBackend()
    await startCall()

    hangUp()
    await flush()
    expect(endReasons()).toEqual(['completed'])

    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    await flush()
    expect(requestsTo('/end')).toHaveLength(1)
  })

  it('el enlace de privacidad tampoco aparece en el camino del código QR', () => {
    render(<DigitalConciergeView />)

    fireEvent.click(screen.getByRole('button', { name: 'Tengo un código QR' }))

    expect(screen.queryByRole('button', { name: 'Ver aviso de privacidad' })).not.toBeInTheDocument()
  })

  it('el panel de desemparejar abre superpuesto (no agrega alto a la pantalla)', () => {
    render(<DigitalConciergeView />)

    const deviceId = screen.getByText(DEVICE_LABEL)
    fireEvent.pointerDown(deviceId)
    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    fireEvent.pointerUp(deviceId)

    const panel = screen.getByRole('heading', { name: 'Desemparejar este kiosko' }).closest('section')
    expect(panel?.parentElement).toHaveClass('fixed', 'inset-0')
  })

  it('la vista QR también es de pantalla fija', () => {
    const { container } = render(<DigitalConciergeView />)

    fireEvent.click(screen.getByRole('button', { name: 'Tengo un código QR' }))

    expect(screen.getByRole('heading', { name: 'Acerque su código QR' })).toBeInTheDocument()
    expect(container.firstElementChild).toHaveClass('h-dvh', 'overflow-hidden')
  })

  it('la llamada muestra a la vez casa, estado, transcripción con scroll propio y datos recopilados', async () => {
    mockBackend({
      toolData: {
        guardar_datos_visitante: {
          saved: { nombre: 'Ana Pérez', rut: '12.345.678-5', patente: 'abcd12', motivo: 'Entrega' },
        },
      },
    })
    await startCall()
    expect(document.querySelector('.h-dvh')).toHaveClass('overflow-hidden')

    act(() => voiceCallbacks().onActivity?.('listening'))
    act(() => voiceCallbacks().onTranscriptDelta?.({ speaker: 'visitor', delta: 'Hola, vengo a dejar un paquete' }))
    runTool('guardar_datos_visitante')

    // Estado de la llamada y casa marcada.
    expect(screen.getByText('Casa 1')).toBeInTheDocument()
    expect(screen.getByText('Escuchando...')).toBeInTheDocument()
    expect(screen.getByText('Conectado')).toBeInTheDocument()

    // Transcripción: el scroll es el de su lista, no el de la página.
    const log = screen.getByRole('log', { name: 'Transcripción de la conversación' })
    expect(log).toHaveClass('overflow-y-auto')
    expect(within(log).getByText('Visitante')).toBeInTheDocument()
    expect(within(log).getByText('Hola, vengo a dejar un paquete')).toBeInTheDocument()

    // Datos recopilados: en un bloque propio (sin teléfono: el conserje ya no lo pide).
    const data = screen.getByRole('region', { name: 'Datos del visitante' })
    expect(within(data).getByText('Nombre')).toBeInTheDocument()
    expect(within(data).getByText('RUT/Pasaporte')).toBeInTheDocument()
    expect(within(data).queryByText('Teléfono')).not.toBeInTheDocument()
    expect(within(data).getByText('Vehículo')).toBeInTheDocument()
    expect(within(data).getByText('Motivo de visita')).toBeInTheDocument()
    expect(within(data).getByText('Ana Pérez')).toBeInTheDocument()
    expect(within(data).getByText('12.345.678-5')).toBeInTheDocument()
    expect(within(data).getByText('ABCD12')).toBeInTheDocument()
    expect(within(data).getByText('Entrega')).toBeInTheDocument()
  })

  it('sin vehículo ni motivo solo se ven nombre y RUT/pasaporte (sin celdas vacías ni teléfono)', async () => {
    mockBackend({
      toolData: { guardar_datos_visitante: { saved: { nombre: 'Ana Pérez', rut: '12.345.678-5', motivo: '' } } },
    })
    await startCall()
    runTool('guardar_datos_visitante')

    const data = screen.getByRole('region', { name: 'Datos del visitante' })
    expect(within(data).getByText('Ana Pérez')).toBeInTheDocument()
    expect(within(data).getByText('12.345.678-5')).toBeInTheDocument()
    expect(within(data).queryByText('Vehículo')).not.toBeInTheDocument()
    expect(within(data).queryByText('Motivo de visita')).not.toBeInTheDocument()
    expect(within(data).queryByText('Teléfono')).not.toBeInTheDocument()
    expect(within(data).getAllByRole('term')).toHaveLength(2)
  })

  it('con vehículo y sin motivo (el caso habitual) se ven nombre, RUT/pasaporte y patente', async () => {
    mockBackend({
      toolData: {
        // Contrato real: sin `telefono`; `motivo` llega en null si el visitante no lo contó.
        guardar_datos_visitante: {
          saved: { nombre: 'Ana Pérez', rut: '12.345.678-5', patente: 'abcd12', motivo: null, casa: null },
        },
      },
    })
    await startCall()
    runTool('guardar_datos_visitante')

    const data = screen.getByRole('region', { name: 'Datos del visitante' })
    expect(within(data).getAllByRole('term').map((term) => term.textContent)).toEqual(['Nombre', 'RUT/Pasaporte', 'Vehículo'])
    expect(within(data).getByText('ABCD12')).toBeInTheDocument()
    expect(within(data).queryByText('—')).not.toBeInTheDocument()
  })

  it('con el residente notificado y sin respuesta, el estado dice que se espera al residente', async () => {
    mockBackend()
    await startCall()
    expect(screen.queryByText('Esperando al residente')).not.toBeInTheDocument()

    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    expect(screen.getByText('Esperando al residente')).toBeInTheDocument()
  })
})

describe('DigitalConciergeView: llamada terminada, vuelta al inicio por inactividad', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  function say(delta: string): void {
    act(() => voiceCallbacks().onTranscriptDelta?.({ speaker: 'visitor', delta }))
  }

  /** Cada forma en que termina una llamada; deja la vista en "Llamada terminada". */
  const endCauses: Array<[string, () => Promise<void>]> = [
    [
      'el visitante la termina',
      async () => {
        hangUp()
        await flush()
      },
    ],
    [
      'el backend cuelga (call_ended)',
      async () => {
        emitCallEnded('finalized')
        await flush()
      },
    ],
    [
      'se cierra la sesión de voz',
      async () => {
        act(() => voiceCallbacks().onSessionClosed?.())
        await flush(KIOSK_SESSION_CLOSED_GRACE_MS)
      },
    ],
  ]

  describe.each(endCauses)('cuando %s', (_cause, endCall) => {
    it('queda en "Llamada terminada" con transcripción y datos, sin micrófono, y vuelve solo a los 15 s', async () => {
      mockBackend({ toolData: { guardar_datos_visitante: { saved: { nombre: 'Ana Pérez' } } } })
      await startCall()
      say('Vengo a dejar un paquete')
      runTool('guardar_datos_visitante')

      await endCall()

      expect(screen.getByText('Llamada terminada')).toBeInTheDocument()
      expect(screen.getByText('Vengo a dejar un paquete')).toBeInTheDocument()
      expect(screen.getByText('Ana Pérez')).toBeInTheDocument()
      expect(document.querySelector('canvas')).toBeNull()
      expect(screen.queryByRole('button', { name: /Terminar llamada/ })).not.toBeInTheDocument()

      await flush(KIOSK_CALL_ENDED_IDLE_MS - 1)
      expect(screen.getByText('Llamada terminada')).toBeInTheDocument()

      await flush(1)
      expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
      expect(screen.queryByText('Vengo a dejar un paquete')).not.toBeInTheDocument()
    })

    it('un toque reinicia el plazo de 15 s', async () => {
      mockBackend()
      await startCall()
      await endCall()

      await flush(KIOSK_CALL_ENDED_IDLE_MS - 1_000)
      fireEvent.pointerDown(document.body)
      await flush(KIOSK_CALL_ENDED_IDLE_MS - 1)
      expect(screen.getByText('Llamada terminada')).toBeInTheDocument()

      await flush(1)
      expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
    })

    it('"Volver al inicio" vuelve de inmediato', async () => {
      mockBackend()
      await startCall()
      await endCall()

      fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))
      await flush()

      expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
    })
  })

  it.each([
    ['scroll', (el: HTMLElement) => fireEvent.scroll(el)],
    ['wheel', (el: HTMLElement) => fireEvent.wheel(el)],
    ['touchstart', (el: HTMLElement) => fireEvent.touchStart(el)],
    ['keydown', (el: HTMLElement) => fireEvent.keyDown(el, { key: 'ArrowDown' })],
  ])('un %s dentro de la transcripción reinicia el plazo', async (_name, interact) => {
    mockBackend()
    await startCall()
    emitCallEnded('finalized')
    await flush()
    const log = screen.getByRole('log', { name: 'Transcripción de la conversación' })

    await flush(KIOSK_CALL_ENDED_IDLE_MS - 1_000)
    interact(log)
    await flush(KIOSK_CALL_ENDED_IDLE_MS - 1)
    expect(screen.getByText('Llamada terminada')).toBeInTheDocument()

    await flush(1)
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('no vuelve al inicio durante una llamada activa', async () => {
    mockBackend()
    await startCall()

    await flush(KIOSK_CALL_ENDED_IDLE_MS * 3)

    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
    expect(screen.queryByText('Llamada terminada')).not.toBeInTheDocument()
  })

  it('no vuelve al inicio mientras se espera al residente', async () => {
    mockBackend()
    await startCall()
    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    await flush(KIOSK_CALL_ENDED_IDLE_MS * 3)

    expect(screen.getByText('Esperando al residente')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('si el visitante termina mientras se esperaba al residente, la respuesta queda sin respuesta', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')
    expect(screen.getByText('Pendiente')).toBeInTheDocument()

    hangUp()
    await flush()

    expect(screen.queryByText('Pendiente')).not.toBeInTheDocument()
    expect(screen.getByText('Sin respuesta')).toBeInTheDocument()
  })
})

describe('DigitalConciergeView: terminar la llamada con confirmación', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('un solo toque no cuelga: pide confirmar y la llamada sigue viva', async () => {
    mockBackend()
    const connection = await startCall()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    await flush()

    expect(screen.getByText('¿Terminar la llamada?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sí, terminar' })).toBeInTheDocument()
    expect(connection.close).not.toHaveBeenCalled()
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it('"Seguir" cancela la confirmación sin colgar', async () => {
    mockBackend()
    const connection = await startCall()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Seguir' }))
    await flush()

    expect(screen.queryByText('¿Terminar la llamada?')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
    expect(connection.close).not.toHaveBeenCalled()
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it('sin confirmar, la pregunta se revierte sola a los 5 s y la llamada sigue', async () => {
    mockBackend()
    const connection = await startCall()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    await flush(KIOSK_END_CALL_CONFIRM_MS - 1)
    expect(screen.getByText('¿Terminar la llamada?')).toBeInTheDocument()

    await flush(1)
    expect(screen.queryByText('¿Terminar la llamada?')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
    expect(connection.close).not.toHaveBeenCalled()
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it('"Sí, terminar" cuelga con motivo completed', async () => {
    mockBackend()
    const connection = await startCall()

    fireEvent.click(screen.getByRole('button', { name: /Terminar llamada/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, terminar' }))
    await flush()

    expect(connection.close).toHaveBeenCalled()
    expect(endReasons()).toEqual(['completed'])
    // La llamada ya no está viva: el control pasa a "Volver al inicio" (un solo toque).
    expect(screen.queryByRole('button', { name: /Terminar llamada/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeInTheDocument()
  })

  it('el botón para terminar vive en la barra superior, antes del estado y la transcripción', async () => {
    mockBackend()
    await startCall()

    const button = screen.getByRole('button', { name: /Terminar llamada/ })
    const log = screen.getByRole('log')
    expect(button.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('DigitalConciergeView: abrir la voz (gpt-live)', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('camino feliz: el offer va al backend con la casa y el socketId, y queda conectada', async () => {
    mockBackend()
    const connection = await startCall()

    expect(requestsTo('/concierge/voice/sessions')).toEqual([
      expect.objectContaining({
        data: { houseNumber: '1', sdpOffer: 'offer-sdp', socketId: 'hub-socket-1' },
      }),
    ])
    expect(connection.session.sessionId).toBe(SESSION_ID)
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
    // La casa marcada queda pre-cargada en el panel.
    expect(screen.getByText('Casa 1')).toBeInTheDocument()
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it('409 (el kiosko ya tiene una llamada): mensaje amable, sin voz y sin /end', async () => {
    mockBackend({ voiceStart: () => Promise.reject(httpError(409)) })
    render(<DigitalConciergeView />)

    await dialHouse()

    expect(screen.getByRole('alert')).toHaveTextContent('ya tiene una llamada en curso')
    expect(screen.queryByText(/status code 409/)).not.toBeInTheDocument()
    expect(voice.connections).toHaveLength(0)
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it.each([502, 503])('%i (OpenAI no disponible): mensaje amable que remite al citófono', async (status) => {
    mockBackend({ voiceStart: () => Promise.reject(httpError(status)) })
    render(<DigitalConciergeView />)

    await dialHouse()

    expect(screen.getByRole('alert')).toHaveTextContent('El servicio de voz no está disponible')
    expect(screen.getByRole('alert')).toHaveTextContent('citófono')
    expect(screen.queryByText(new RegExp(`status code ${status}`))).not.toBeInTheDocument()
    expect(voice.connections).toHaveLength(0)
  })

  it('429: mensaje de throttling amable', async () => {
    mockBackend({ voiceStart: () => Promise.reject(httpError(429)) })
    render(<DigitalConciergeView />)

    await dialHouse()

    expect(screen.getByRole('alert')).toHaveTextContent(RATE_LIMIT_MESSAGE)
    expect(screen.queryByText(/status code 429/)).not.toBeInTheDocument()
  })

  it('falla la conexión WebRTC tras crear la sesión: error en pantalla y la sesión del backend se cierra', async () => {
    voice.connectError = new Error('No se pudo establecer la conexión de voz a tiempo')
    mockBackend()
    render(<DigitalConciergeView />)

    await dialHouse()

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo establecer la conexión de voz a tiempo')
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])

    // "Cambiar Casa" no vuelve a cerrarla.
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar Casa' }))
    await flush()
    expect(requestsTo('/end')).toHaveLength(1)
  })

  it('el transporte recibe el tope de 20 s para llegar a session.started', async () => {
    mockBackend()
    await startCall()

    expect(voice.options[0].startTimeoutMs).toBe(20_000)
  })

  it('"Cambiar Casa" mientras negocia: abandona el intento y cierra la sesión que llega tarde', async () => {
    let resolveStart: (value: unknown) => void = () => undefined
    mockBackend({
      voiceStart: () =>
        new Promise((resolve) => {
          resolveStart = resolve
        }),
    })
    render(<DigitalConciergeView />)
    await dialHouse()

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar Casa' }))
    await flush()
    expect(requestsTo('/end')).toHaveLength(0)

    // La respuesta tardía del backend ya no abre la llamada y su sesión se cierra.
    resolveStart({ data: { sessionId: SESSION_ID, sdpAnswer: 'answer-sdp', maxCallSeconds: MAX_CALL_SECONDS } })
    await flush()
    await flush()

    expect(voice.connections).toHaveLength(0)
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
  })

  it('Terminar llamada: cierra la voz y llama a /voice/sessions/:id/end una sola vez', async () => {
    mockBackend()
    const connection = await startCall()

    hangUp()
    await flush()

    expect(connection.close).toHaveBeenCalled()
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
    expect(endReasons()).toEqual(['completed'])

    // Tras colgar queda el resultado a la vista y el botón vuelve al inicio sin cerrar de nuevo.
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    await flush()
    expect(requestsTo('/end')).toHaveLength(1)
  })

  it('desmontar con la llamada activa cierra con motivo cancelled', async () => {
    mockBackend()
    await startCall()

    cleanup()
    await flush()

    expect(endReasons()).toEqual(['cancelled'])
  })

  it('un cierre fallido por la red conserva el motivo al reintentar desde la cola', async () => {
    let attempts = 0
    mockBackend({
      end: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new AxiosError('Network Error', 'ERR_NETWORK')
        }
        return { data: undefined, status: 204 }
      },
    })
    await startCall()

    cleanup()
    await flush()
    await flush(KIOSK_END_QUEUE_RETRY_MS)

    expect(endReasons()).toEqual(['cancelled', 'cancelled'])
  })

  it('carrera de arranque: call_ended ANTES de la respuesta del POST: aborta la conexión y no llama a /end', async () => {
    voice.startHangs = true
    let resolveStart: (value: unknown) => void = () => undefined
    mockBackend({
      voiceStart: () =>
        new Promise((resolve) => {
          resolveStart = resolve
        }),
    })
    render(<DigitalConciergeView />)
    await dialHouse()

    // El socket entrega el call_ended mientras el POST sigue en vuelo.
    emitCallEnded('closed')
    resolveStart({ data: { sessionId: SESSION_ID, sdpAnswer: 'answer-sdp', maxCallSeconds: MAX_CALL_SECONDS } })
    await flush()
    await flush()

    expect(voice.connections).toHaveLength(0)
    expect(requestsTo('/end')).toHaveLength(0)
    expect(screen.getByRole('heading', { name: 'Marcar Casa/Departamento' })).toBeInTheDocument()
  })

  it('carrera de arranque: call_ended early con reason error muestra el aviso de corte', async () => {
    voice.startHangs = true
    let resolveStart: (value: unknown) => void = () => undefined
    mockBackend({
      voiceStart: () =>
        new Promise((resolve) => {
          resolveStart = resolve
        }),
    })
    render(<DigitalConciergeView />)
    await dialHouse()

    emitCallEnded('error')
    resolveStart({ data: { sessionId: SESSION_ID, sdpAnswer: 'answer-sdp', maxCallSeconds: MAX_CALL_SECONDS } })
    await flush()
    await flush()

    expect(requestsTo('/end')).toHaveLength(0)
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
  })

  it('carrera de arranque: call_ended DESPUÉS del POST y antes de session.started aborta de inmediato (sin esperar 20 s)', async () => {
    voice.startHangs = true
    mockBackend()
    render(<DigitalConciergeView />)
    await dialHouse()

    expect(voice.options).toHaveLength(1)
    const { signal } = voice.options[0]
    expect(signal?.aborted).toBe(false)

    emitCallEnded('finalized')
    await flush()

    expect(signal?.aborted).toBe(true)
    expect(voice.connections).toHaveLength(0)
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it('"Cambiar Casa" durante la conexión aborta la conexión pendiente (micrófono libre)', async () => {
    voice.startHangs = true
    mockBackend()
    render(<DigitalConciergeView />)
    await dialHouse()
    const { signal } = voice.options[0]

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar Casa' }))
    await flush()

    expect(signal?.aborted).toBe(true)
    expect(endReasons()).toEqual(['cancelled'])
  })
})

describe('DigitalConciergeView: eventos de la llamada (concierge:voice_event)', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('tool_result de guardar_datos_visitante llena el panel de datos recolectados', async () => {
    mockBackend({
      toolData: {
        guardar_datos_visitante: { saved: { nombre: 'Ana Pérez', patente: 'ABCD12', motivo: 'Entrega' } },
      },
    })
    await startCall()

    runTool('guardar_datos_visitante')

    expect(screen.getByText('Ana Pérez')).toBeInTheDocument()
    expect(screen.getByText('ABCD12')).toBeInTheDocument()
    expect(screen.getByText('Entrega')).toBeInTheDocument()
  })

  it('"Residente notificado" muestra la casa y la cantidad, nunca nombres', async () => {
    mockBackend({
      toolData: {
        buscar_residente: { encontrado: true, casa: 'A-1', residentes: [{ id: 'r-1' }, { id: 'r-2' }], cantidad_residentes: 2 },
        notificar_residente: { notificado: true, mensaje: 'ok', cantidad_notificados: 2 },
      },
    })
    await startCall()

    runTool('buscar_residente')
    // Encontrar la casa no es notificar.
    expect(screen.queryByText('Residente notificado')).not.toBeInTheDocument()

    runTool('notificar_residente')
    expect(screen.getByText('Residente notificado')).toBeInTheDocument()
    expect(screen.getByText('2 residentes de la casa A-1')).toBeInTheDocument()
  })

  it('con un solo residente notificado: "Residente de la casa X"', async () => {
    mockBackend({ toolData: { notificar_residente: { notificado: true, mensaje: 'ok', cantidad_notificados: 1 } } })
    await startCall()

    runTool('notificar_residente')

    expect(screen.getByText('Residente de la casa 1')).toBeInTheDocument()
  })

  it('notificar_residente con notificado:false no muestra espera', async () => {
    mockBackend({ toolData: { notificar_residente: { notificado: false, mensaje: 'no' } } })
    await startCall()

    runTool('notificar_residente')

    expect(screen.queryByText('Residente notificado')).not.toBeInTheDocument()
  })

  it('un tool_result fallido o de otra sesión se ignora', async () => {
    mockBackend({ toolData: { buscar_residente: { encontrado: true, casa: 'Z-9' } } })
    await startCall()

    emitVoiceEvent({ type: 'tool_result', tool: 'buscar_residente', result: { success: false, error: 'x' } })
    emitVoiceEvent({
      type: 'tool_result',
      sessionId: 'otra-sesion',
      tool: 'buscar_residente',
      result: { success: true, data: { encontrado: true, casa: 'Z-9' } },
    })

    expect(screen.queryByText('Z-9')).not.toBeInTheDocument()
  })

  it('awaiting_resident: muestra la respuesta pendiente de la espera', async () => {
    mockBackend()
    await startCall()
    expect(screen.queryByText('Residente notificado')).not.toBeInTheDocument()

    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    expect(screen.getByText('Residente notificado')).toBeInTheDocument()
    expect(screen.getByText('Pendiente')).toBeInTheDocument()
  })

  describe('aviso de cierre (closing)', () => {
    const CLOSING_TEXT = 'La llamada terminará en unos segundos'

    it('aparece con closing, el botón de colgar sigue disponible y desaparece con closing_cancelled', async () => {
      mockBackend()
      await startCall()
      expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument()

      emitVoiceEvent({ type: 'closing', reason: 'farewell', deadlineMs: 8000, expectFarewell: true })
      expect(screen.getByText(CLOSING_TEXT)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeEnabled()

      emitVoiceEvent({ type: 'closing_cancelled' })
      expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument()
    })

    it('desaparece cuando la llamada termina (call_ended)', async () => {
      mockBackend()
      await startCall()
      emitVoiceEvent({ type: 'closing', reason: 'silence', deadlineMs: 8000, expectFarewell: true })
      expect(screen.getByText(CLOSING_TEXT)).toBeInTheDocument()

      emitCallEnded('finalized')
      await flush()
      expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument()
    })

    it('un closing de otra sesión o fuera de contrato se ignora', async () => {
      mockBackend()
      await startCall()
      emitVoiceEvent({ type: 'closing', sessionId: 'otra-sesion', reason: 'farewell', deadlineMs: 8000, expectFarewell: true })
      emitVoiceEvent({ type: 'closing', reason: 'inventado', deadlineMs: 8000, expectFarewell: true })
      emitVoiceEvent({ type: 'closing', reason: 'max', deadlineMs: -1, expectFarewell: false })
      expect(screen.queryByText(CLOSING_TEXT)).not.toBeInTheDocument()
    })

    it('sin Web Audio (jsdom) el kiosko no cuelga por su cuenta: manda el backend', async () => {
      mockBackend()
      const connection = await startCall()
      emitVoiceEvent({ type: 'closing', reason: 'farewell', deadlineMs: 8000, expectFarewell: false })
      await flush()
      expect(connection.close).not.toHaveBeenCalled()
      expect(screen.getByText(CLOSING_TEXT)).toBeInTheDocument()
    })
  })

  it('insistencia: tras un rechazo, una espera nueva vuelve a Pendiente y muestra la segunda decisión', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })
    emitResidentResponse({ approved: false })
    expect(screen.queryByText('Pendiente')).not.toBeInTheDocument()

    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })
    expect(screen.getByText('Pendiente')).toBeInTheDocument()

    emitResidentResponse({ approved: true, entryRegistered: true })
    expect(screen.getByText('El residente aprobó la visita. El acceso quedó habilitado.')).toBeInTheDocument()
  })

  it('la respuesta del residente (socket) solo se muestra: aprobada con ingreso registrado', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    emitResidentResponse({ approved: true, entryRegistered: true })
    expect(screen.getByText('El residente aprobó la visita. El acceso quedó habilitado.')).toBeInTheDocument()

    // Una segunda notificación no duplica el aviso.
    emitResidentResponse({ approved: false })
    expect(screen.queryByText('El residente rechazó la visita.')).not.toBeInTheDocument()
    // El kiosko no cuelga ni cierra nada por su cuenta: eso lo hace el backend.
    await flush(60_000)
    expect(requestsTo('/end')).toHaveLength(0)
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('nombra lo que se abre: el portón si viene en vehículo, la puerta si viene a pie', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')

    emitResidentResponse({ approved: true, entryRegistered: true, access: 'vehicular' })

    expect(screen.getByText('El residente aprobó la visita. El portón se está abriendo.')).toBeInTheDocument()
    expect(screen.queryByText(/La puerta se está abriendo/)).not.toBeInTheDocument()
  })

  it('aprobada sin apertura en vehículo: dice que el portón no se abrió', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')

    emitResidentResponse({ approved: true, entryRegistered: false, access: 'vehicular' })

    expect(screen.getByText(/el portón no se abrió automáticamente/i)).toBeInTheDocument()
  })

  it('aprobada sin apertura automática: fail-closed, no dice que pase', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')

    emitResidentResponse({ approved: true, entryRegistered: false })

    expect(screen.getByText(/el acceso no se abrió automáticamente/i)).toBeInTheDocument()
    expect(screen.queryByText(/El acceso quedó habilitado/)).not.toBeInTheDocument()
  })

  it('rechazada: lo muestra', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')

    emitResidentResponse({ approved: false })

    expect(screen.getByText('El residente rechazó la visita.')).toBeInTheDocument()
  })

  it('call_ended finalized: cierra la voz SIN llamar a /end, deja el resultado y vuelve solo al inicio', async () => {
    mockBackend()
    const connection = await startCall()
    runTool('notificar_residente')
    emitResidentResponse({ approved: true, entryRegistered: true })

    emitCallEnded('finalized')
    await flush()

    expect(connection.close).toHaveBeenCalled()
    expect(requestsTo('/end')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Terminar llamada/ })).not.toBeInTheDocument()
    // El resultado sigue a la vista unos segundos.
    expect(screen.getByText('El residente aprobó la visita. El acceso quedó habilitado.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeInTheDocument()

    await flush(KIOSK_CALL_ENDED_IDLE_MS)
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('"Volver al inicio" tras la llamada adelanta el regreso', async () => {
    mockBackend()
    await startCall()
    emitCallEnded('finalized')
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))

    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('call_ended timeout durante la espera: avisa que el residente no respondió', async () => {
    mockBackend()
    const connection = await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    emitCallEnded('timeout')
    await flush()

    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByText(/El residente no respondió/)).toBeInTheDocument()
    expect(requestsTo('/end')).toHaveLength(0)
  })

  it('call_ended closed durante la espera: solicitud no completada', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    emitCallEnded('closed')
    await flush()

    expect(screen.getByText(/La solicitud no pudo completarse o expiró/)).toBeInTheDocument()
  })

  it('call_ended error: corte con aviso a pantalla completa', async () => {
    mockBackend()
    const connection = await startCall()

    emitCallEnded('error')
    await flush()

    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
  })

  it('un call_ended de otra sesión se ignora', async () => {
    mockBackend()
    const connection = await startCall()

    emitVoiceEvent({ type: 'call_ended', sessionId: 'otra-sesion', reason: 'finalized' })
    await flush()

    expect(connection.close).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('un payload que no cumple el contrato se descarta', async () => {
    mockBackend()
    const connection = await startCall()

    act(() => {
      socketMock.handlers.get('concierge:voice_event')?.forEach((handler) => {
        handler({ type: 'call_ended', sessionId: SESSION_ID, reason: 'inventado' })
        handler(null)
        handler('texto')
      })
    })

    expect(connection.close).not.toHaveBeenCalled()
  })

  it('session.closed por el canal sin call_ended: cierra tras la gracia; si llega call_ended, manda ése', async () => {
    mockBackend()
    const connection = await startCall()

    act(() => {
      voiceCallbacks().onSessionClosed?.()
    })
    await flush(KIOSK_SESSION_CLOSED_GRACE_MS - 1)
    expect(connection.close).not.toHaveBeenCalled()
    await flush(1)
    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeInTheDocument()
  })

  it('red de seguridad: sin call_ended, cuelga a maxCallSeconds + margen', async () => {
    mockBackend()
    const connection = await startCall()
    const limit = MAX_CALL_SECONDS * 1000 + KIOSK_CALL_MAX_MARGIN_MS

    // La actividad de la llamada mantiene viva la sesión ante el vigía de 6 min.
    for (let elapsed = 0; elapsed < limit - 60_000; elapsed += 60_000) {
      await flush(60_000)
      act(() => voiceCallbacks().onActivity?.('speaking'))
    }
    expect(connection.close).not.toHaveBeenCalled()

    await flush(60_000)
    expect(connection.close).toHaveBeenCalled()
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
    expect(endReasons()).toEqual(['timeout'])
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('el estado de la voz se refleja en la pantalla (escuchando / hablando)', async () => {
    mockBackend()
    await startCall()

    act(() => voiceCallbacks().onActivity?.('listening'))
    expect(screen.getByText('Escuchando...')).toBeInTheDocument()

    act(() => voiceCallbacks().onActivity?.('speaking'))
    expect(screen.getByText('Hablando...')).toBeInTheDocument()

    act(() => voiceCallbacks().onActivity?.('idle'))
    expect(screen.getByText('Esperando...')).toBeInTheDocument()
  })

  describe('transcripción en vivo', () => {
    function say(speaker: 'visitor' | 'agent', delta: string): void {
      act(() => voiceCallbacks().onTranscriptDelta?.({ speaker, delta }))
    }

    it('agrupa los deltas en turnos por hablante, distingue visitante y Sofía y los intercala con los avisos', async () => {
      mockBackend()
      await startCall()
      vi.setSystemTime(new Date('2026-01-01T12:00:00'))

      say('agent', 'Buenas tardes, ')
      say('agent', 'soy Sofía.')
      vi.advanceTimersByTime(300)
      say('visitor', 'Hola, vengo a la casa 1')
      vi.advanceTimersByTime(300)
      say('visitor', '2')

      const log = screen.getByRole('log', { name: 'Transcripción de la conversación' })
      expect(within(log).getByText('Buenas tardes, soy Sofía.')).toBeInTheDocument()
      expect(within(log).getByText('Hola, vengo a la casa 12')).toBeInTheDocument()
      expect(within(log).getAllByText('Sofía')).toHaveLength(1)
      expect(within(log).getAllByText('Visitante')).toHaveLength(1)
      expect(screen.getByText('2 mensajes')).toBeInTheDocument()

      // Un aviso del sistema entra en la misma línea de tiempo, después de lo ya dicho.
      vi.advanceTimersByTime(300)
      runTool('notificar_residente')
      emitResidentResponse({ approved: false })
      const rejected = within(log).getByText(/rechaz/i)
      const lastTurn = within(log).getByText('Hola, vengo a la casa 12')
      expect(lastTurn.compareDocumentPosition(rejected) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('una pausa sin deltas parte el turno del mismo hablante', async () => {
      mockBackend()
      await startCall()

      say('visitor', 'Mi nombre es Ana')
      vi.advanceTimersByTime(KIOSK_TRANSCRIPT_TURN_GAP_MS + 1)
      say('visitor', 'Vengo por una entrega')

      const log = screen.getByRole('log')
      expect(within(log).getByText('Mi nombre es Ana')).toBeInTheDocument()
      expect(within(log).getByText('Vengo por una entrega')).toBeInTheDocument()
      expect(screen.getByText('2 mensajes')).toBeInTheDocument()
    })

    it('ordena por la línea de tiempo de la sesión: el visitante que llega tarde queda antes de lo que Sofía dijo después', async () => {
      mockBackend()
      await startCall()
      const timed = (speaker: 'visitor' | 'agent', delta: string, startMs: number, endMs: number) =>
        act(() => voiceCallbacks().onTranscriptDelta?.({ speaker, delta, startMs, endMs }))

      timed('agent', 'Buenas tardes.', 0, 800)
      timed('agent', '¿En qué ayudo?', 3_000, 3_600)
      timed('visitor', 'Vengo a la casa 12', 1_500, 2_600)

      const log = screen.getByRole('log')
      const text = log.textContent ?? ''
      expect(text.indexOf('Buenas tardes.')).toBeLessThan(text.indexOf('Vengo a la casa 12'))
      expect(text.indexOf('Vengo a la casa 12')).toBeLessThan(text.indexOf('¿En qué ayudo?'))
      expect(screen.getByText('3 mensajes')).toBeInTheDocument()
    })

    it('Terminar llamada deja la transcripción a la vista y se borra de la memoria al volver al inicio', async () => {
      mockBackend()
      await startCall()
      say('visitor', 'Mi RUT es 12.345.678-5')
      expect(screen.getByText('Mi RUT es 12.345.678-5')).toBeInTheDocument()

      hangUp()
      await flush()
      expect(screen.getByText('Mi RUT es 12.345.678-5')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))
      await flush()

      expect(screen.queryByText(/12.345.678-5/)).not.toBeInTheDocument()
    })

    it('al terminar la llamada (call_ended) el habla y el resultado siguen a la vista hasta volver al inicio', async () => {
      mockBackend()
      await startCall()
      runTool('notificar_residente')
      say('visitor', 'Mi teléfono es 912345678')
      expect(screen.getByText('Mi teléfono es 912345678')).toBeInTheDocument()
      emitResidentResponse({ approved: true, entryRegistered: true })

      emitCallEnded('finalized')
      await flush()

      expect(screen.getByText('Mi teléfono es 912345678')).toBeInTheDocument()
      expect(screen.getByText('El residente aprobó la visita. El acceso quedó habilitado.')).toBeInTheDocument()

      await flush(KIOSK_CALL_ENDED_IDLE_MS)
      expect(screen.queryByText(/912345678/)).not.toBeInTheDocument()
    })

    it('un delta que llega tras terminar la llamada no revive la transcripción', async () => {
      mockBackend()
      await startCall()
      const callbacks = voiceCallbacks()
      emitCallEnded('finalized')
      await flush()

      act(() => callbacks.onTranscriptDelta?.({ speaker: 'visitor', delta: 'rezagado' }))

      expect(screen.queryByText('rezagado')).not.toBeInTheDocument()
    })

    it('volver al inicio y entrar a otra llamada arranca sin transcripción previa', async () => {
      mockBackend()
      await startCall()
      say('visitor', 'secreto 99')
      emitCallEnded('finalized')
      await flush(KIOSK_CALL_ENDED_IDLE_MS)

      expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
      expect(screen.queryByText('secreto 99')).not.toBeInTheDocument()
    })
  })
})

// ---------------------------------------------------------------------------
// Kiosko autosuficiente: conectividad, cortes, reposo y QR de visitas
// ---------------------------------------------------------------------------

// Cámara falsa para el camino del QR (el detalle de cada resultado vive en KioskQrMode.test.tsx).
const qrScanner = vi.hoisted(() => {
  let onDecoded: ((text: string) => void) | undefined
  return {
    start: vi.fn(async (_camera: unknown, _config: unknown, onSuccess: (text: string) => void) => {
      onDecoded = onSuccess
    }),
    stop: vi.fn(async (): Promise<void> => undefined),
    clear: vi.fn(),
    decode(text: string) {
      onDecoded?.(text)
    },
  }
})
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    start = qrScanner.start
    stop = qrScanner.stop
    clear = qrScanner.clear
  },
}))

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })
}

function networkError(): AxiosError {
  return new AxiosError('Network Error', 'ERR_NETWORK')
}

const DIAL_HEADING = { name: 'Marcar Casa/Departamento' }

describe('DigitalConciergeView: conectividad (sin red)', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
    mockBackend()
  })

  it('offline → overlay "Sin conexión, use el citófono" y todo queda inerte; online → se retira solo', async () => {
    const { container } = render(<DigitalConciergeView />)
    expect(screen.queryByText('Use el citófono')).not.toBeInTheDocument()

    setNavigatorOnline(false)

    expect(screen.getByText('Sin conexión')).toBeInTheDocument()
    expect(screen.getByText('Use el citófono')).toBeInTheDocument()
    expect(container.querySelector('[inert]')).not.toBeNull()

    // La red vuelve, pero el aviso se va recién cuando el backend responde.
    setNavigatorOnline(true)
    await flush()

    expect(requestsTo('/concierge/device')).toHaveLength(1)
    expect(screen.queryByText('Use el citófono')).not.toBeInTheDocument()
    expect(container.querySelector('[inert]')).toBeNull()
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('arranca ya sin red (recarga sin conexión): muestra el aviso desde el primer render', () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })

    render(<DigitalConciergeView />)

    expect(screen.getByText('Use el citófono')).toBeInTheDocument()
  })

  it('hay red pero el backend no responde: avisa tras dos latidos fallidos y se recupera sola', async () => {
    let down = true
    mockBackend({ device: async () => (down ? Promise.reject(networkError()) : { data: { hubId: 'h' } }) })
    render(<DigitalConciergeView />)

    // Un solo latido fallido no tapa el kiosko: se confirma pronto.
    await flush(KIOSK_PING_INTERVAL_MS)
    expect(screen.queryByText('Use el citófono')).not.toBeInTheDocument()

    await flush(KIOSK_PING_RECHECK_MS)
    expect(KIOSK_PING_FAILURES_BEFORE_DOWN).toBe(2)
    expect(screen.getByText('Use el citófono')).toBeInTheDocument()
    expect(screen.getByText(/El sistema no responde por ahora/)).toBeInTheDocument()

    down = false
    await flush(KIOSK_PING_RECOVERY_MS)
    expect(screen.queryByText('Use el citófono')).not.toBeInTheDocument()
  })

  it('un error de red o un timeout NUNCA desempareja el kiosko', async () => {
    mockBackend({ device: () => Promise.reject(networkError()) })
    render(<DigitalConciergeView />)

    await flush(KIOSK_PING_INTERVAL_MS + KIOSK_PING_RECHECK_MS + KIOSK_PING_RECOVERY_MS * 3)

    expect(screen.getByText('Use el citófono')).toBeInTheDocument()
    expect(kioskCredentialStore.get()).toEqual(CREDENTIAL)
    expect(screen.queryByRole('heading', { name: 'Emparejar este kiosko' })).not.toBeInTheDocument()
  })

  it('un 5xx del latido tampoco desempareja', async () => {
    mockBackend({ device: () => Promise.reject(httpError(503)) })
    render(<DigitalConciergeView />)

    await flush(KIOSK_PING_INTERVAL_MS + KIOSK_PING_RECHECK_MS)

    expect(screen.getByText('Use el citófono')).toBeInTheDocument()
    expect(kioskCredentialStore.get()).toEqual(CREDENTIAL)
  })

  it('en cambio un 401 del latido SÍ desempareja (la credencial ya no vale)', async () => {
    mockBackend({ device: () => Promise.reject(httpError(401)) })
    render(<DigitalConciergeView />)

    await flush(KIOSK_PING_INTERVAL_MS)

    expect(kioskCredentialStore.get()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Emparejar este kiosko' })).toBeInTheDocument()
  })

  it('un 429 del latido no es una caída: el backend respondió', async () => {
    mockBackend({ device: () => Promise.reject(httpError(429)) })
    render(<DigitalConciergeView />)

    await flush(KIOSK_PING_INTERVAL_MS * 3)

    expect(screen.queryByText('Use el citófono')).not.toBeInTheDocument()
  })
})
function emitConnectionState(state: RTCPeerConnectionState): void {
  act(() => {
    voiceCallbacks().onConnectionStateChange?.(state)
  })
}

describe('DigitalConciergeView: corte a mitad de llamada', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('la conexión WebRTC falla: cierra la voz, avisa y vuelve solo al inicio a los 8 s', async () => {
    mockBackend()
    const connection = await startCall()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()

    emitConnectionState('failed')
    await flush()

    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
    expect(connection.close).toHaveBeenCalled()
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
    expect(screen.queryByRole('button', { name: /Terminar llamada/ })).not.toBeInTheDocument()

    await flush(KIOSK_CONNECTION_LOST_NOTICE_MS - 1)
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()

    await flush(1)
    expect(screen.queryByText('Se perdió la conexión')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('"Volver al inicio" adelanta el regreso', async () => {
    mockBackend()
    await startCall()

    emitConnectionState('failed')
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }))

    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('"connecting" y "connected" no cortan nada', async () => {
    mockBackend()
    const connection = await startCall()

    emitConnectionState('connecting')
    emitConnectionState('connected')
    await flush()

    expect(screen.queryByText('Se perdió la conexión')).not.toBeInTheDocument()
    expect(connection.close).not.toHaveBeenCalled()
  })

  it('"disconnected" da 8 s de gracia: si vuelve "connected" no corta', async () => {
    mockBackend()
    const connection = await startCall()

    emitConnectionState('disconnected')
    await flush(KIOSK_TRANSPORT_ERROR_GRACE_MS - 1)
    emitConnectionState('connected')
    await flush(KIOSK_TRANSPORT_ERROR_GRACE_MS * 2)

    expect(connection.close).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('"disconnected" sin recuperación: corta a los 8 s', async () => {
    mockBackend()
    const connection = await startCall()

    emitConnectionState('disconnected')
    await flush(KIOSK_TRANSPORT_ERROR_GRACE_MS)

    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
  })

  it('colgar a propósito (Terminar llamada) no se confunde con un corte', async () => {
    mockBackend()
    await startCall()

    hangUp()
    await flush()
    // Cerrar la voz hace que WebRTC pase a "closed": ya no es la llamada vigente.
    emitConnectionState('closed')
    await flush()

    expect(screen.queryByText('Se perdió la conexión')).not.toBeInTheDocument()
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
  })

  it('corte en la espera del residente: se cierra la sesión y deja de escuchar la respuesta', async () => {
    mockBackend()
    await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'awaiting_resident', waiting: true })

    emitConnectionState('failed')
    await flush()
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
    expect(socketMock.handlers.get(`visitor:response:${SESSION_ID}`)?.size ?? 0).toBe(0)
  })

  it('si el cierre en el backend falla por la red, queda en cola y se reintenta al volver la conexión', async () => {
    let endAttempts = 0
    mockBackend({
      end: async () => {
        endAttempts += 1
        if (endAttempts === 1) {
          throw networkError()
        }
        return { data: undefined, status: 204 }
      },
    })
    await startCall()

    emitConnectionState('failed')
    await flush()
    expect(requestsTo('/end')).toHaveLength(1)
    expect(kioskEndSessionQueue.size).toBe(1)

    await flush(KIOSK_END_QUEUE_RETRY_MS)
    expect(requestsTo('/end')).toHaveLength(2)
    expect(requestsTo('/end')[1]).toEqual(expect.objectContaining({ url: END_URL }))
    expect(kioskEndSessionQueue.size).toBe(0)
  })

  it('sin red por más de 10 s en plena llamada: se da por cortada (aunque el transporte no avise)', async () => {
    mockBackend({ device: () => Promise.reject(networkError()) })
    const connection = await startCall()

    setNavigatorOnline(false)
    await flush(KIOSK_CALL_OFFLINE_GRACE_MS - 1)
    expect(connection.close).not.toHaveBeenCalled()

    await flush(1)
    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
    expect(endReasons()).toEqual(['timeout'])
  })

  it('un microcorte (la red vuelve dentro del margen) no corta la llamada', async () => {
    mockBackend()
    const connection = await startCall()

    setNavigatorOnline(false)
    await flush(KIOSK_CALL_OFFLINE_GRACE_MS / 2)
    setNavigatorOnline(true)
    // Primero el latido que confirma la red; recién después corre el resto del margen.
    await flush()
    await flush(KIOSK_CALL_OFFLINE_GRACE_MS)

    expect(connection.close).not.toHaveBeenCalled()
    expect(screen.queryByText('Se perdió la conexión')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('sin red en la espera del residente: también vuelve al inicio', async () => {
    mockBackend({ device: () => Promise.reject(networkError()) })
    const connection = await startCall()
    runTool('notificar_residente')

    setNavigatorOnline(false)
    await flush(KIOSK_CALL_OFFLINE_GRACE_MS)

    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
  })

  it('un error del servidor de voz sin señales de vida corta la llamada a los 8 s', async () => {
    mockBackend()
    const connection = await startCall()

    act(() => voiceCallbacks().onError?.('rate_limit_exceeded'))
    expect(screen.getByRole('alert')).toHaveTextContent('Hubo un problema con la conexión de voz.')
    expect(screen.getByRole('alert')).not.toHaveTextContent('rate_limit_exceeded')

    await flush(KIOSK_TRANSPORT_ERROR_GRACE_MS - 1)
    expect(connection.close).not.toHaveBeenCalled()

    await flush(1)
    expect(connection.close).toHaveBeenCalled()
    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument()
    expect(endReasons()).toEqual(['cancelled'])
  })

  it('un error puntual seguido de actividad no corta la llamada y se limpia', async () => {
    mockBackend()
    const connection = await startCall()

    act(() => voiceCallbacks().onError?.(null))
    act(() => voiceCallbacks().onActivity?.('listening'))
    await flush(KIOSK_TRANSPORT_ERROR_GRACE_MS * 2)

    expect(connection.close).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })
})

describe('DigitalConciergeView: vigía de la sesión (6 min)', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
    // Sin que el tope de duración del backend (más corto que 6 min) tape al vigía.
    mockBackend({ maxCallSeconds: 3_600 })
  })

  it('una llamada sin ninguna actividad por 6 min se reinicia sola al inicio', async () => {
    const connection = await startCall()

    await flush(KIOSK_WATCHDOG_MS - 1)
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()

    await flush(1)
    expect(connection.close).toHaveBeenCalled()
    expect(requestsTo('/end')).toEqual([expect.objectContaining({ url: END_URL })])
    expect(endReasons()).toEqual(['timeout'])
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('la actividad de la llamada mantiene viva la sesión', async () => {
    const connection = await startCall()

    await flush(KIOSK_WATCHDOG_MS - 60_000)
    act(() => voiceCallbacks().onActivity?.('speaking'))
    await flush(KIOSK_WATCHDOG_MS - 60_000)

    expect(connection.close).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('una conexión fallida (error en pantalla, "Cambiar Casa") vuelve sola al inicio a los 60 s', async () => {
    mockBackend({ voiceStart: () => Promise.reject(httpError(429)) })
    render(<DigitalConciergeView />)
    await dialHouse()
    expect(screen.getByRole('alert')).toHaveTextContent(RATE_LIMIT_MESSAGE)

    await flush(KIOSK_IDLE_RESET_MS)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })
})

describe('DigitalConciergeView: inactividad y salvapantallas', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
    mockBackend()
  })

  function typedDigits(): string {
    return (screen.getByPlaceholderText('Ej: 15') as HTMLInputElement).value
  }

  it('a los 60 s sin toques en el teclado vuelve al inicio y limpia los dígitos', async () => {
    render(<DigitalConciergeView />)
    fireEvent.click(screen.getByRole('button', { name: 'Número 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Número 2' }))
    expect(typedDigits()).toBe('12')

    await flush(KIOSK_IDLE_RESET_MS - 1)
    expect(typedDigits()).toBe('12')

    await flush(1)
    expect(typedDigits()).toBe('')
  })

  it('cada toque reinicia la cuenta de los 60 s', async () => {
    render(<DigitalConciergeView />)
    fireEvent.click(screen.getByRole('button', { name: 'Número 1' }))

    await flush(KIOSK_IDLE_RESET_MS - 1_000)
    fireEvent.pointerDown(document.body)
    await flush(KIOSK_IDLE_RESET_MS - 1_000)
    expect(typedDigits()).toBe('1')

    await flush(1_000)
    expect(typedDigits()).toBe('')
  })

  it('a los 90 s en el inicio aparece el salvapantallas; un toque lo despierta', async () => {
    const { container } = render(<DigitalConciergeView />)
    const wakeUp = { name: 'Toque la pantalla para continuar' }

    await flush(KIOSK_SCREENSAVER_AFTER_MS - 1)
    expect(screen.queryByRole('button', wakeUp)).not.toBeInTheDocument()

    await flush(1)
    expect(screen.getByRole('button', wakeUp)).toBeInTheDocument()
    expect(container.querySelector('[inert]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', wakeUp))
    expect(screen.queryByRole('button', wakeUp)).not.toBeInTheDocument()
    expect(container.querySelector('[inert]')).toBeNull()
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('el logo del salvapantallas cambia de lugar cada 60 s', async () => {
    render(<DigitalConciergeView />)
    await flush(KIOSK_SCREENSAVER_AFTER_MS)

    const mark = screen.getByTestId('screensaver-mark')
    const first = { left: mark.style.left, top: mark.style.top }

    await flush(59_999)
    expect({ left: mark.style.left, top: mark.style.top }).toEqual(first)

    await flush(1)
    expect({ left: mark.style.left, top: mark.style.top }).not.toEqual(first)
  })

  it('tras despertar, vuelve a dormir con otros 90 s de inactividad', async () => {
    render(<DigitalConciergeView />)
    const wakeUp = { name: 'Toque la pantalla para continuar' }
    await flush(KIOSK_SCREENSAVER_AFTER_MS)
    fireEvent.click(screen.getByRole('button', wakeUp))

    await flush(KIOSK_SCREENSAVER_AFTER_MS - 1)
    expect(screen.queryByRole('button', wakeUp)).not.toBeInTheDocument()

    await flush(1)
    expect(screen.getByRole('button', wakeUp)).toBeInTheDocument()
  })

  it('nunca se activa durante una llamada', async () => {
    await startCall()

    await flush(KIOSK_SCREENSAVER_AFTER_MS * 2)

    expect(screen.queryByRole('button', { name: 'Toque la pantalla para continuar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
  })

  it('nunca se activa durante la espera del residente', async () => {
    await startCall()
    await runTool('notificar_residente')

    await flush(KIOSK_SCREENSAVER_AFTER_MS * 1.9)

    expect(screen.queryByRole('button', { name: 'Toque la pantalla para continuar' })).not.toBeInTheDocument()
  })

  it('el salvapantallas no atraviesa el toque: despertar no aprieta una tecla de abajo', async () => {
    render(<DigitalConciergeView />)
    await flush(KIOSK_SCREENSAVER_AFTER_MS)

    fireEvent.click(screen.getByRole('button', { name: 'Toque la pantalla para continuar' }))

    expect(typedDigits()).toBe('')
  })
})

describe('DigitalConciergeView: modo kiosko del documento', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
    mockBackend()
  })

  it('fuerza el tema oscuro y el modo kiosko mientras está montada, y los quita al salir', () => {
    const { unmount } = render(<DigitalConciergeView />)

    expect(document.documentElement).toHaveClass('kiosk-dark', 'kiosk-mode')
    expect(document.documentElement.style.colorScheme).toBe('dark')

    unmount()

    expect(document.documentElement).not.toHaveClass('kiosk-dark')
    expect(document.documentElement).not.toHaveClass('kiosk-mode')
  })

  it('inyecta el manifest del kiosko solo mientras la vista está montada', () => {
    const { unmount } = render(<DigitalConciergeView />)
    expect(document.head.querySelector('link[rel="manifest"]')).toHaveAttribute('href', '/kiosk.webmanifest')

    unmount()
    expect(document.head.querySelector('link[rel="manifest"]')).toBeNull()
  })

  it('bloquea el menú contextual', () => {
    render(<DigitalConciergeView />)

    const event = new Event('contextmenu', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })

  it('usa la altura dinámica del viewport y las áreas seguras (no h-screen)', () => {
    const { container } = render(<DigitalConciergeView />)

    const root = container.firstElementChild
    expect(root).toHaveClass('h-dvh')
    expect(root).not.toHaveClass('h-screen')
    expect(root?.className).toContain('env(safe-area-inset-bottom)')
  })
})

describe('DigitalConciergeView: QR de visitas (camino del inicio)', () => {
  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
  })

  it('el inicio ofrece los dos caminos: marcar departamento y "Tengo un código QR"', () => {
    mockBackend()
    render(<DigitalConciergeView />)

    expect(screen.getByRole('button', { name: 'Marcar departamento' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Tengo un código QR' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
  })

  it('QR válido: canjea, muestra "Bienvenido" y a los 6 s vuelve al inicio con la cámara liberada', async () => {
    mockBackend()
    render(<DigitalConciergeView />)

    fireEvent.click(screen.getByRole('button', { name: 'Tengo un código QR' }))
    await flush()
    expect(qrScanner.start).toHaveBeenCalledWith(
      { facingMode: 'user' },
      expect.anything(),
      expect.any(Function),
      expect.any(Function),
    )
    expect(screen.getByText('La cámara solo lee el código; no se guardan imágenes.')).toBeInTheDocument()

    act(() => {
      qrScanner.decode('ABCD1234')
    })
    await flush()

    expect(requestsTo('/concierge/qr/redeem')).toEqual([expect.objectContaining({ data: { qrCode: 'ABCD1234', source: 'camera' } })])
    expect(screen.getByText('Bienvenido')).toBeInTheDocument()
    expect(screen.getByText('La puerta se está abriendo.')).toBeInTheDocument()
    expect(qrScanner.stop).toHaveBeenCalled()

    await flush(KIOSK_QR_RESULT_MS)
    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
    expect(screen.queryByText('Bienvenido')).not.toBeInTheDocument()
  })

  it('sin ningún código por 30 s vuelve al inicio y libera la cámara', async () => {
    mockBackend()
    render(<DigitalConciergeView />)
    fireEvent.click(screen.getByRole('button', { name: 'Tengo un código QR' }))
    await flush()

    await flush(KIOSK_QR_SCAN_TIMEOUT_MS)

    expect(screen.getByRole('heading', DIAL_HEADING)).toBeInTheDocument()
    expect(qrScanner.stop).toHaveBeenCalled()
    expect(requestsTo('/concierge/qr/redeem')).toHaveLength(0)
  })

  it('un 401 al canjear desempareja el kiosko y libera la cámara', async () => {
    mockBackend({ redeem: () => Promise.reject(httpError(401)) })
    render(<DigitalConciergeView />)
    fireEvent.click(screen.getByRole('button', { name: 'Tengo un código QR' }))
    await flush()

    act(() => {
      qrScanner.decode('ABCD1234')
    })
    await flush()

    expect(kioskCredentialStore.get()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Emparejar este kiosko' })).toBeInTheDocument()
    expect(qrScanner.stop).toHaveBeenCalled()
  })
})

// ------------------------------------------------------------ llamada directa con el residente (§17)

const directMedia = vi.hoisted(() => ({
  options: [] as Array<{
    microphoneTrack: unknown
    signaling: { publish: (offer: string) => Promise<string>; listen: (offer: string) => Promise<string> }
    onPlaybackBlocked?: () => void
  }>,
  close: vi.fn(),
  resumePlayback: vi.fn(async () => true),
}))
vi.mock('@/services/directCallTransport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/directCallTransport')>()
  return {
    ...actual,
    connectDirectCallMedia: vi.fn(async (options: (typeof directMedia.options)[number]) => {
      directMedia.options.push(options)
      return { close: directMedia.close, resumePlayback: directMedia.resumePlayback }
    }),
  }
})

describe('DigitalConciergeView: llamada directa con el residente', () => {
  const CALL_ID = '0f8b2c1e-3333-4333-8333-333333333333'
  const DIRECT_END_URL = `/concierge/session/${SESSION_ID}/direct-call/end`
  const micTrack = { kind: 'audio', stop: vi.fn() }
  let statusBody: Record<string, unknown>

  beforeEach(() => {
    kioskCredentialStore.save(CREDENTIAL)
    directMedia.options.length = 0
    statusBody = { active: true, residentResponse: 'pending', visitId: 'v-1', entryRegistered: null }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [micTrack], getAudioTracks: () => [micTrack] })) },
    })
    mockBackend()
    const base = apiMock.request.getMockImplementation()
    apiMock.request.mockImplementation(async (config: RequestConfig) => {
      const url = config.url ?? ''
      if (url.includes('/direct-call/whip') || url.includes('/direct-call/whep')) return { data: { answer: 'v=0 answer' } }
      if (url === DIRECT_END_URL) return { data: { ended: true } }
      if (url === `/concierge/session/${SESSION_ID}/status`) return { data: statusBody }
      return base?.(config)
    })
  })

  async function startDirectCall(): Promise<FakeVoiceConnection> {
    const connection = await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'direct_call', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 })
    emitVoiceEvent({ type: 'call_ended', reason: 'handoff' })
    await flush()
    return connection
  }

  it('el handoff cierra solo a Sofía (conserva el micrófono) y muestra "Comunicando con el residente"', async () => {
    const connection = await startDirectCall()

    expect(connection.close).toHaveBeenCalledWith({ keepMicrophone: true })
    expect(micTrack.stop).not.toHaveBeenCalled()
    expect(screen.getByText('Comunicando con el residente')).toBeInTheDocument()
    // La sesión sigue: nadie llamó a /voice/sessions/:id/end ni volvió al inicio.
    expect(requestsTo(END_URL)).toHaveLength(0)
    expect(screen.getByRole('button', { name: /Terminar llamada/ })).toBeInTheDocument()
    // WHIP/WHEP con el mismo micrófono y la credencial del kiosko.
    expect(directMedia.options[0].microphoneTrack).toBe(micTrack)
    await directMedia.options[0].signaling.publish('v=0 offer')
    expect(requestsTo('/direct-call/whip')[0].data).toEqual({ callId: CALL_ID, offer: 'v=0 offer' })
  })

  it('connected → "Hablando con el residente"; Colgar cuelga SOLO esa conversación y queda esperando la decisión', async () => {
    await startDirectCall()
    emitVoiceEvent({ type: 'direct_call', phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 })

    expect(screen.getByText('Hablando con el residente')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Colgar' }))
    await flush()

    expect(requestsTo(DIRECT_END_URL)).toHaveLength(1)
    expect(requestsTo(END_URL)).toHaveLength(0)
    expect(directMedia.close).toHaveBeenCalled()
    expect(micTrack.stop).toHaveBeenCalled()
    expect(screen.getByText('Esperando la decisión del residente')).toBeInTheDocument()
    expect(screen.getByText(/Colgaste\./)).toBeInTheDocument()
  })

  it('"Terminar llamada" hablando con el residente también cuelga solo esa conversación', async () => {
    await startDirectCall()
    emitVoiceEvent({ type: 'direct_call', phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 })
    hangUp()
    await flush()
    expect(requestsTo(DIRECT_END_URL)).toHaveLength(1)
    expect(requestsTo(END_URL)).toHaveLength(0)
  })

  it('ended con requestPending: espera; la decisión llega por visitor:response y la llamada termina con ese resultado', async () => {
    await startDirectCall()
    emitVoiceEvent({ type: 'direct_call', phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 })
    emitVoiceEvent({ type: 'direct_call', phase: 'ended', callId: CALL_ID, cause: 'resident_hangup', requestPending: true })

    expect(screen.getByText('Esperando la decisión del residente')).toBeInTheDocument()
    expect(screen.getByText(/El residente terminó la conversación/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Colgar' })).not.toBeInTheDocument()

    emitResidentResponse({ approved: true, entryRegistered: true, access: 'pedestrian' })
    await flush()

    expect(screen.getByText('Llamada terminada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeInTheDocument()
    expect(requestsTo(END_URL)).toHaveLength(0)
  })

  it('pendiente tras cortar: /status de respaldo trae la decisión si el socket no la entrega', async () => {
    await startDirectCall()
    emitVoiceEvent({ type: 'direct_call', phase: 'ended', callId: CALL_ID, cause: 'connect_timeout', requestPending: true })
    statusBody = { active: true, residentResponse: 'denied', visitId: 'v-1', entryRegistered: null }
    await flush(KIOSK_DIRECT_CALL_STATUS_POLL_MS)
    await flush()
    expect(screen.getByText('Llamada terminada')).toBeInTheDocument()
  })

  it('revisión H: al recibir ringing, Sofía deja de oír a la visita (muteOutgoing) sin cerrar su voz todavía', async () => {
    const connection = await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'direct_call', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 })
    await flush()
    expect(connection.muteOutgoing).toHaveBeenCalledTimes(1)
    expect(connection.close).not.toHaveBeenCalled()
    expect(micTrack.stop).not.toHaveBeenCalled()
  })

  it('revisión G: la llamada directa terminó ANTES del handoff -> el handoff no conserva el micrófono', async () => {
    const connection = await startCall()
    runTool('notificar_residente')
    emitVoiceEvent({ type: 'direct_call', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 })
    await flush()
    emitVoiceEvent({ type: 'direct_call', phase: 'ended', callId: CALL_ID, cause: 'connect_timeout', requestPending: true })
    await flush()
    expect(micTrack.stop).not.toHaveBeenCalled()

    emitVoiceEvent({ type: 'call_ended', reason: 'handoff' })
    await flush()
    expect(connection.close).toHaveBeenCalledWith(undefined)
    expect(connection.close).not.toHaveBeenCalledWith({ keepMicrophone: true })
    expect(micTrack.stop).toHaveBeenCalled()
    expect(screen.getByText('Esperando la decisión del residente')).toBeInTheDocument()
  })

  it('pendiente → /status resuelve → finalizado: el micrófono se detiene al terminar la conversación, no al final', async () => {
    await startDirectCall()
    emitVoiceEvent({ type: 'direct_call', phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 })
    emitVoiceEvent({ type: 'direct_call', phase: 'ended', callId: CALL_ID, cause: 'visitor_hangup', requestPending: true, pendingDecisionMs: 120_000 })
    await flush()
    // Durante la espera de la decisión ya no hay micrófono abierto.
    expect(micTrack.stop).toHaveBeenCalled()
    expect(directMedia.close).toHaveBeenCalled()
    expect(screen.getByText('Esperando la decisión del residente')).toBeInTheDocument()

    statusBody = { active: true, residentResponse: 'approved', visitId: 'v-1', entryRegistered: true }
    await flush(KIOSK_DIRECT_CALL_STATUS_POLL_MS)
    await flush()
    expect(screen.getByText('Llamada terminada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeInTheDocument()
    // Sofía ya no estaba: nadie llama a /voice/sessions/:id/end.
    expect(requestsTo(END_URL)).toHaveLength(0)
  })

  it('audio del residente bloqueado: muestra "Toca para escuchar" y lo reanuda', async () => {
    await startDirectCall()
    act(() => {
      directMedia.options[0].onPlaybackBlocked?.()
    })
    const button = screen.getByRole('button', { name: 'Toca para escuchar' })
    fireEvent.click(button)
    await flush()
    expect(directMedia.resumePlayback).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Toca para escuchar' })).not.toBeInTheDocument()
  })

  it('el aviso de cierre automático (closing) no aparece durante la llamada directa', async () => {
    await startDirectCall()
    emitVoiceEvent({ type: 'closing', reason: 'silence', deadlineMs: 8_000, expectFarewell: false })
    expect(screen.queryByText('La llamada terminará en unos segundos')).not.toBeInTheDocument()
  })

  it('session.closed de Sofía tras el traspaso no corta la llamada', async () => {
    await startCall()
    emitVoiceEvent({ type: 'direct_call', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 })
    act(() => {
      voiceCallbacks().onSessionClosed?.()
    })
    emitVoiceEvent({ type: 'call_ended', reason: 'handoff' })
    await flush(KIOSK_SESSION_CLOSED_GRACE_MS + 1_000)
    expect(screen.getByText('Comunicando con el residente')).toBeInTheDocument()
  })
})
