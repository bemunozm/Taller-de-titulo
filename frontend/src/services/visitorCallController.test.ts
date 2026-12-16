import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VisitorSession } from '@/api/VisitorAccessAPI'
import { VisitorCallRejectedError, type VisitorCallRejectionCode, type VisitorCallStartResponse } from '@/api/VisitorCallAPI'
import { ApiError } from '@/helpers/httpErrors'
import type { LiveVoiceCallbacks, LiveVoiceOptions } from './liveVoiceTransport'
import {
  CALL_APPROVAL_PROCESSING_LIMIT_MS,
  CALL_STATUS_POLL_MS,
  CALL_TRANSPORT_GRACE_MS,
  VisitorCallController,
  type VisitorCallApi,
  type VisitorCallDeps,
  type VisitorCallSocket,
} from './visitorCallController'
import { VisitorSessionClient } from './visitorSessionClient'

// CI has no VITE_API_URL: the real client would throw on import (the session client imports the real API module).
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const START = Date.parse('2026-12-15T12:00:00.000Z')
const TWENTY_MIN = 20 * 60_000
const SESSION_ID = 'call-1'
const VOICE_EVENT = 'concierge:voice_event'
const RESPONSE_EVENT = `visitor:response:${SESSION_ID}`

class FakeSocket implements VisitorCallSocket {
  connected = true
  private readonly handlers = new Map<string, Set<(payload: unknown) => void>>()
  connect = vi.fn()
  refreshAuth = vi.fn()
  reconnectNow = vi.fn()
  disconnect = vi.fn()
  isConnected = () => this.connected
  whenConnected = vi.fn(async () => this.connected)
  on = (event: string, handler: (payload: unknown) => void) => {
    const set = this.handlers.get(event) ?? new Set()
    set.add(handler)
    this.handlers.set(event, set)
    return () => {
      set.delete(handler)
    }
  }
  emit(event: string, payload: unknown): void {
    this.handlers.get(event)?.forEach((handler) => handler(payload))
  }
  listeners(event: string): number {
    return this.handlers.get(event)?.size ?? 0
  }
}

function fakeMicrophone() {
  const track = { stop: vi.fn(), addEventListener: vi.fn() }
  return { stream: { getTracks: () => [track] } as unknown as MediaStream, track }
}

interface SetupOptions {
  now?: () => number
  start?: VisitorCallApi['start']
  status?: VisitorCallApi['status']
  requestMicrophone?: () => Promise<MediaStream>
  open?: (accessToken: string, currentToken?: string) => Promise<VisitorSession>
  maxCallSeconds?: number
  visible?: () => boolean
  startClosingAssist?: VisitorCallDeps['startClosingAssist']
}

function setup(options: SetupOptions = {}) {
  const clock = { now: START }
  const now = options.now ?? (() => clock.now)
  let counter = 0
  const open = vi.fn(
    options.open ??
      (async (): Promise<VisitorSession> => ({
        visitorToken: `vt-${(counter += 1)}`,
        expiresAt: new Date(now() + TWENTY_MIN).toISOString(),
        condominium: { name: 'San Lorenzo' },
      })),
  )
  const session = new VisitorSessionClient('access-token', { open, redeem: vi.fn(), now })
  const response: VisitorCallStartResponse = { sessionId: SESSION_ID, sdpAnswer: 'v=0 answer', maxCallSeconds: options.maxCallSeconds ?? 360 }
  const api = {
    start: vi.fn(options.start ?? (async () => response)),
    end: vi.fn(async () => undefined),
    status: vi.fn(options.status ?? (async () => ({ active: true, residentResponse: 'pending', visitId: null, entryRegistered: null }))),
    endOnUnload: vi.fn(),
  }
  const socket = new FakeSocket()
  const microphone = fakeMicrophone()
  const requestMicrophone = vi.fn(options.requestMicrophone ?? (async () => microphone.stream))
  const voiceClose = vi.fn()
  let callbacks: LiveVoiceCallbacks = {}
  const connectVoice = vi.fn(async (voiceOptions: LiveVoiceOptions<VisitorCallStartResponse>) => {
    callbacks = voiceOptions.callbacks ?? {}
    const negotiated = await voiceOptions.negotiate('v=0 offer')
    return { session: negotiated, close: voiceClose }
  })
  const onGone = vi.fn()
  const controller = new VisitorCallController({
    session,
    api,
    socket,
    connectVoice,
    requestMicrophone,
    onGone,
    now,
    isPageVisible: options.visible ?? (() => true),
    startClosingAssist: options.startClosingAssist ?? (() => null),
  })
  return { controller, api, socket, open, session, clock, microphone, requestMicrophone, connectVoice, voiceClose, onGone, callbacks: () => callbacks }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('VisitorCallController: llamada completa', () => {
  it('flujo feliz: micrófono, sesión, socket, voz; datos, espera, aprobación y fin por call_ended', async () => {
    const { controller, api, socket, requestMicrophone, voiceClose } = setup()
    await controller.start('A-303')

    expect(requestMicrophone).toHaveBeenCalledTimes(1)
    expect(api.start).toHaveBeenCalledWith('vt-1', { houseNumber: 'A-303', sdpOffer: 'v=0 offer' })
    // El socket se abre ANTES de crear la llamada: los primeros eventos no se pierden.
    expect(socket.connect.mock.invocationCallOrder[0]).toBeLessThan(api.start.mock.invocationCallOrder[0])
    expect(controller.getState()).toMatchObject({ phase: 'live', house: 'A-303', problem: null })

    socket.emit(VOICE_EVENT, {
      type: 'tool_result',
      sessionId: SESSION_ID,
      tool: 'guardar_datos_visitante',
      result: { success: true, data: { saved: { nombre: 'Ana Pérez', rut: '12.345.678-5', patente: 'abcd12', motivo: null, casa: 'A-303' }, ok: true } },
    })
    expect(controller.getState().collected).toEqual({ name: 'Ana Pérez', document: '12.345.678-5', plate: 'ABCD12', reason: undefined })

    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
    expect(controller.getState().awaitingResident).toBe(true)

    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true, timestamp: new Date().toISOString() })
    expect(controller.getState()).toMatchObject({ decision: 'admitted', awaitingResident: false, phase: 'live' })

    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    await flush()
    expect(controller.getState()).toMatchObject({ phase: 'ended', outcome: 'admitted' })
    expect(voiceClose).toHaveBeenCalled()
    // El backend colgó: el cliente no vuelve a cerrarla.
    expect(api.end).not.toHaveBeenCalled()
    expect(socket.listeners(RESPONSE_EVENT)).toBe(0)
  })

  it('ignora eventos de otra llamada y payloads que no cumplen el contrato', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: 'otra', reason: 'finalized' })
    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: 'si' })
    socket.emit(RESPONSE_EVENT, { sessionId: 'otra', approved: true, entryRegistered: true })
    await flush()
    expect(controller.getState()).toMatchObject({ phase: 'live', awaitingResident: false, decision: null })
  })

  it('aprobada sin apertura (entryRegistered false) NO es un "pasa"', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: false })
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    await flush()
    expect(controller.getState().outcome).toBe('approved-not-opened')
  })

  it('guarda qué se abre (access) que trae la respuesta del residente', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    expect(controller.getState().access).toBeNull()
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true, access: 'vehicular' })
    expect(controller.getState()).toMatchObject({ decision: 'admitted', access: 'vehicular' })
  })

  it('un access desconocido o ausente queda en null (se habla del acceso en general)', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true, access: 'helicoptero' })
    expect(controller.getState()).toMatchObject({ decision: 'admitted', access: null })
  })

  it('el access también llega por /status (respaldo del socket)', async () => {
    vi.useFakeTimers()
    const status = vi.fn(async () => ({ active: true, residentResponse: 'approved', visitId: 'v-1', entryRegistered: true, access: 'pedestrian' }))
    const { controller, socket } = setup({ now: () => Date.now(), status })
    socket.connected = false
    await controller.start('A-303')
    await vi.advanceTimersByTimeAsync(CALL_STATUS_POLL_MS)
    expect(controller.getState()).toMatchObject({ decision: 'admitted', access: 'pedestrian' })
  })

  it('rechazada por el residente', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: false, entryRegistered: false })
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    await flush()
    expect(controller.getState().outcome).toBe('denied')
  })

  it('resultado por consulta de /status cuando el socket no está conectado', async () => {
    vi.useFakeTimers()
    const status = vi.fn(async () => ({ active: true, residentResponse: 'denied', visitId: 'v-1', entryRegistered: false }))
    const { controller, socket, api } = setup({ now: () => Date.now(), status })
    socket.connected = false
    await controller.start('A-303')
    expect(api.status).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(CALL_STATUS_POLL_MS)
    expect(api.status).toHaveBeenCalledWith('vt-1', SESSION_ID)
    expect(controller.getState().decision).toBe('denied')
  })

  it('aprobada pero sin resultado del ingreso por 30 s: se informa como "no se abrió"', async () => {
    vi.useFakeTimers()
    const status = vi.fn(async () => ({ active: true, residentResponse: 'approved', visitId: 'v-1', entryRegistered: null }))
    const { controller, socket } = setup({ now: () => Date.now(), status })
    socket.connected = false
    await controller.start('A-303')
    await vi.advanceTimersByTimeAsync(CALL_STATUS_POLL_MS)
    expect(controller.getState().decision).toBeNull()
    await vi.advanceTimersByTimeAsync(CALL_APPROVAL_PROCESSING_LIMIT_MS + CALL_STATUS_POLL_MS)
    expect(controller.getState().decision).toBe('approved-not-opened')
  })

  it('call_ended por tiempo tras avisar al residente, sin respuesta: concilia con /status y dice "no respondió"', async () => {
    const { controller, socket, api } = setup()
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'timeout' })
    await flush()
    expect(api.status).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({ phase: 'ended', outcome: 'no-response' })
  })

  it('la última consulta trae la aprobación que el socket no entregó', async () => {
    const status = vi.fn(async () => ({ active: false, residentResponse: 'approved', visitId: 'v-1', entryRegistered: true }))
    const { controller, socket } = setup({ status })
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    await flush()
    expect(controller.getState().outcome).toBe('admitted')
  })

  it('call_ended por error: se cortó la llamada', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'error' })
    await flush()
    expect(controller.getState().outcome).toBe('connection-lost')
  })

  it('call_ended sin haber avisado a nadie: la llamada terminó', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    await flush()
    expect(controller.getState().outcome).toBe('finished')
  })
})

describe('VisitorCallController: errores al iniciar', () => {
  const codes: VisitorCallRejectionCode[] = ['call_already_active', 'line_busy', 'house_unavailable', 'daily_limit_reached', 'too_many_calls']

  it.each(codes)('rechazo "%s": vuelve a idle con ese problema y suelta el micrófono', async (code) => {
    const { controller, api, microphone, voiceClose } = setup({
      start: async () => {
        throw new VisitorCallRejectedError(code)
      },
    })
    await controller.start('A-303')
    expect(controller.getState()).toMatchObject({ phase: 'idle', problem: code, house: 'A-303' })
    expect(microphone.track.stop).toHaveBeenCalled()
    expect(voiceClose).not.toHaveBeenCalled()
    expect(api.end).not.toHaveBeenCalled()
  })

  it('un 429 sin `code` se trata igual que "too_many_calls"', async () => {
    const { controller } = setup({
      start: async () => {
        throw new ApiError('Demasiadas solicitudes', 429)
      },
    })
    await controller.start('A-303')
    expect(controller.getState().problem).toBe('too_many_calls')
  })

  it.each([
    [400, 'house_unavailable'],
    [403, 'unexpected'],
    [408, 'voice-unavailable'],
    [502, 'voice-unavailable'],
  ] as const)('HTTP %i sin code -> %s', async (status, problem) => {
    const { controller } = setup({
      start: async () => {
        throw new ApiError('x', status)
      },
    })
    await controller.start('A-303')
    expect(controller.getState().problem).toBe(problem)
  })

  it('429 por token inválido repetido (en vez de 401): no reintenta la renovación y deriva a portería', async () => {
    const { controller, api, open } = setup({
      start: async () => {
        throw new ApiError('Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.', 429)
      },
    })
    await controller.start('A-303')
    expect(api.start).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(controller.getState().problem).toBe('too_many_calls')
  })

  it('429 al renovar la sesión antes de llamar: tampoco hay bucle', async () => {
    let opens = 0
    const { controller, api, open } = setup({
      open: async () => {
        opens += 1
        throw new ApiError('Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.', 429)
      },
    })
    await controller.start('A-303')
    expect(opens).toBe(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(api.start).not.toHaveBeenCalled()
    expect(controller.getState().problem).toBe('too_many_calls')
  })

  it('sin conexión', async () => {
    const { controller } = setup({
      start: async () => {
        throw new ApiError('sin red', null, null, null, true)
      },
    })
    await controller.start('A-303')
    expect(controller.getState().problem).toBe('offline')
  })

  it('401: renueva la sesión UNA vez, reintenta con el token nuevo y reconecta el socket a la sala nueva', async () => {
    let calls = 0
    const { controller, api, open, socket } = setup({
      start: async () => {
        calls += 1
        if (calls === 1) throw new ApiError('vencida', 401)
        return { sessionId: SESSION_ID, sdpAnswer: 'v=0 answer', maxCallSeconds: 360 }
      },
    })
    await controller.start('A-303')
    expect(api.start.mock.calls.map(([token]) => token)).toEqual(['vt-1', 'vt-2'])
    expect(open).toHaveBeenCalledTimes(2)
    expect(controller.getState().phase).toBe('live')
    expect(socket.refreshAuth).toHaveBeenCalledTimes(1)
  })

  it('401 dos veces: no entra en bucle y lo informa', async () => {
    const { controller, api } = setup({
      start: async () => {
        throw new ApiError('vencida', 401)
      },
    })
    await controller.start('A-303')
    expect(api.start).toHaveBeenCalledTimes(2)
    expect(controller.getState().problem).toBe('session')
  })

  it.each([
    ['NotAllowedError', 'mic-denied'],
    ['NotFoundError', 'mic-missing'],
    ['NotReadableError', 'mic-busy'],
  ] as const)('micrófono %s -> %s, sin abrir sesión ni llamada', async (name, problem) => {
    const { controller, api, open } = setup({
      requestMicrophone: async () => {
        throw Object.assign(new Error(name), { name })
      },
    })
    await controller.start('A-303')
    expect(controller.getState()).toMatchObject({ phase: 'idle', problem })
    expect(open).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
  })

  it('afiche sin vigencia (404 al abrir la sesión): avisa a la página, sin problema propio', async () => {
    const { controller, onGone } = setup({
      open: async () => {
        throw new ApiError('no', 404)
      },
    })
    await controller.start('A-303')
    expect(onGone).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({ phase: 'idle', problem: null })
  })
})

describe('VisitorCallController: sesión del visitante', () => {
  it('renueva antes de llamar si a la sesión le queda poco (misma identidad) y rehace el handshake del socket', async () => {
    const { controller, session, open, socket, clock, api } = setup()
    await session.ensureSession()
    await controller.start('A-303')
    expect(socket.connect).toHaveBeenCalledTimes(1)
    controller.hangUp()

    // Quedan 7 min: no cabe una llamada completa.
    clock.now += 13 * 60_000
    await controller.start('A-303')
    expect(open).toHaveBeenLastCalledWith('access-token', 'vt-1')
    expect(socket.refreshAuth).toHaveBeenCalledTimes(1)
    expect(api.start).toHaveBeenLastCalledWith('vt-2', expect.anything())
  })

  it('con la llamada viva renueva la sesión antes de que venza y reconecta el socket con el token nuevo', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    const { controller, session, open, socket } = setup({ now: () => Date.now(), maxCallSeconds: 900 })
    await session.ensureSession()
    vi.setSystemTime(START + 11 * 60_000)
    await controller.start('A-303')
    expect(open).toHaveBeenCalledTimes(1)

    // Le quedaban 9 min: se renueva cuando faltan 2.
    await vi.advanceTimersByTimeAsync(7 * 60_000)
    expect(open).toHaveBeenLastCalledWith('access-token', 'vt-1')
    expect(socket.refreshAuth).toHaveBeenCalledTimes(1)
    expect(controller.getState().phase).toBe('live')
  })
})

describe('VisitorCallController: colgar y abandonar', () => {
  it('"Colgar" cierra la voz y termina la llamada en el backend como completada', async () => {
    const { controller, api, voiceClose } = setup()
    await controller.start('A-303')
    controller.hangUp()
    await flush()
    expect(voiceClose).toHaveBeenCalled()
    expect(api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'completed')
    expect(controller.getState()).toMatchObject({ phase: 'ended', outcome: 'hung-up' })
  })

  it('colgar después de la decisión conserva la decisión', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true })
    controller.hangUp()
    expect(controller.getState().outcome).toBe('admitted')
  })

  it('pagehide termina la llamada con la petición que sobrevive a la página (token y sessionId)', async () => {
    const { controller, api } = setup()
    await controller.start('A-303')
    controller.handlePageHide()
    expect(api.endOnUnload).toHaveBeenCalledWith('vt-1', SESSION_ID)
    expect(api.end).not.toHaveBeenCalled()
    expect(controller.isActive()).toBe(false)
  })

  it('pagehide sin llamada no envía nada', () => {
    const { controller, api } = setup()
    controller.handlePageHide()
    expect(api.endOnUnload).not.toHaveBeenCalled()
  })

  it('cancelar mientras el navegador pide el micrófono: no abre sesión ni llamada y suelta el micrófono que llegue tarde', async () => {
    let grant: (stream: MediaStream) => void = () => undefined
    const microphone = fakeMicrophone()
    const { controller, api, open } = setup({ requestMicrophone: () => new Promise((resolve) => (grant = resolve)) })
    const starting = controller.start('A-303')
    expect(controller.getState()).toMatchObject({ phase: 'starting', startStep: 'microphone' })
    controller.cancelStart()
    grant(microphone.stream)
    await starting
    expect(microphone.track.stop).toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
    expect(controller.getState().phase).toBe('idle')
  })

  it('colgar mientras se crea la llamada: la que el backend alcanzó a crear se cierra como cancelada', async () => {
    let answer: (response: VisitorCallStartResponse) => void = () => undefined
    const { controller, api } = setup({ start: () => new Promise((resolve) => (answer = resolve)) })
    const starting = controller.start('A-303')
    await flush()
    expect(api.start).toHaveBeenCalled()
    controller.hangUp()
    answer({ sessionId: SESSION_ID, sdpAnswer: 'v=0 answer', maxCallSeconds: 360 })
    await starting
    await flush()
    expect(api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'cancelled')
    expect(controller.isActive()).toBe(false)
  })

  it('desmontar con la llamada viva la cierra en el backend y suelta el socket', async () => {
    const { controller, api, socket } = setup()
    await controller.start('A-303')
    controller.dispose()
    await flush()
    expect(api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'cancelled')
    expect(socket.disconnect).toHaveBeenCalled()
  })
})

describe('VisitorCallController: segundo plano', () => {
  it('el enlace de voz se interrumpe en segundo plano: no corta; al volver reconecta el socket y concilia', async () => {
    vi.useFakeTimers()
    let visible = false
    const { controller, api, socket, callbacks } = setup({ now: () => Date.now(), visible: () => visible })
    await controller.start('A-303')
    callbacks().onConnectionStateChange?.('disconnected')
    controller.handleHidden()
    await vi.advanceTimersByTimeAsync(CALL_TRANSPORT_GRACE_MS * 3)
    expect(controller.getState()).toMatchObject({ phase: 'live', unstable: true })

    visible = true
    controller.handleVisible()
    expect(socket.reconnectNow).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.status).toHaveBeenCalled()

    // Sigue sin recuperarse con la página a la vista: ahora sí se corta y se cierra en el backend.
    await vi.advanceTimersByTimeAsync(CALL_TRANSPORT_GRACE_MS)
    expect(controller.getState()).toMatchObject({ phase: 'ended', outcome: 'connection-lost' })
    expect(api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'cancelled')
  })

  it('si el enlace se recupera antes del plazo, la llamada sigue', async () => {
    vi.useFakeTimers()
    const { controller, callbacks } = setup({ now: () => Date.now() })
    await controller.start('A-303')
    callbacks().onConnectionStateChange?.('disconnected')
    await vi.advanceTimersByTimeAsync(CALL_TRANSPORT_GRACE_MS / 2)
    callbacks().onConnectionStateChange?.('connected')
    await vi.advanceTimersByTimeAsync(CALL_TRANSPORT_GRACE_MS)
    expect(controller.getState()).toMatchObject({ phase: 'live', unstable: false })
  })
})

describe('VisitorCallController: aviso y corte asistido del cierre', () => {
  function assistSpy() {
    let hangUp: () => void = () => undefined
    const handle = { beginClosing: vi.fn(), cancelClosing: vi.fn(), stop: vi.fn() }
    const start = vi.fn((_source: unknown, onHangUp: () => void) => {
      hangUp = onHangUp
      return handle
    })
    return { start, handle, hangUp: () => hangUp() }
  }

  it('closing muestra el aviso y arma el corte; closing_cancelled lo retira y aborta', async () => {
    const assist = assistSpy()
    const { controller, socket } = setup({ startClosingAssist: assist.start })
    await controller.start('A-303')
    expect(assist.start).toHaveBeenCalledTimes(1)

    socket.emit(VOICE_EVENT, { type: 'closing', sessionId: SESSION_ID, reason: 'farewell', deadlineMs: 8000, expectFarewell: true })
    expect(controller.getState().closing).toBe(true)
    expect(assist.handle.beginClosing).toHaveBeenCalledWith(true)

    socket.emit(VOICE_EVENT, { type: 'closing_cancelled', sessionId: SESSION_ID })
    expect(controller.getState().closing).toBe(false)
    expect(assist.handle.cancelClosing).toHaveBeenCalledTimes(1)
  })

  it('el corte asistido llama al /end de siempre con completed y el call_ended cierra todo', async () => {
    const assist = assistSpy()
    const { controller, socket, api, voiceClose } = setup({ startClosingAssist: assist.start })
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'closing', sessionId: SESSION_ID, reason: 'silence', deadlineMs: 8000, expectFarewell: false })

    assist.hangUp()
    await flush()
    expect(api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'completed')
    // Sigue viva hasta que el backend confirma (el aviso se mantiene).
    expect(controller.getState()).toMatchObject({ phase: 'live', closing: true })

    socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'finalized' })
    await flush()
    expect(controller.getState()).toMatchObject({ phase: 'ended', closing: false })
    expect(assist.handle.stop).toHaveBeenCalled()
    expect(voiceClose).toHaveBeenCalled()
  })

  it('colgar a mano sigue disponible durante el closing y detiene el corte asistido', async () => {
    const assist = assistSpy()
    const { controller, socket, api } = setup({ startClosingAssist: assist.start })
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'closing', sessionId: SESSION_ID, reason: 'max', deadlineMs: 8000, expectFarewell: true })
    controller.hangUp()
    await flush()
    expect(api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'completed')
    expect(assist.handle.stop).toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({ phase: 'ended', closing: false })
  })

  it('sin Web Audio (startClosingAssist devuelve null) el aviso igual aparece y no cuelga por su cuenta', async () => {
    const { controller, socket, api } = setup()
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'closing', sessionId: SESSION_ID, reason: 'farewell', deadlineMs: 8000, expectFarewell: true })
    await flush()
    expect(controller.getState().closing).toBe(true)
    expect(api.end).not.toHaveBeenCalled()
  })
})

describe('VisitorCallController: insistencia tras un rechazo (segunda ronda)', () => {
  it('un awaiting_resident tras la decisión abre una ronda nueva y muestra la decisión de la segunda solicitud', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: false })
    expect(controller.getState().decision).toBe('denied')

    // La visita insiste: el backend vuelve a la espera.
    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
    expect(controller.getState()).toMatchObject({ decision: null, awaitingResident: true })

    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true, access: 'pedestrian' })
    expect(controller.getState()).toMatchObject({ decision: 'admitted', awaitingResident: false })
  })

  it('un awaiting_resident:false no borra la decisión', async () => {
    const { controller, socket } = setup()
    await controller.start('A-303')
    socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: false })
    socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: false })
    expect(controller.getState().decision).toBe('denied')
  })
})
