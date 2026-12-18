import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VisitorSession } from '@/api/VisitorAccessAPI'
import type { VisitorCallStartResponse } from '@/api/VisitorCallAPI'
import type { LiveVoiceCallbacks, LiveVoiceCloseOptions, LiveVoiceOptions } from './liveVoiceTransport'
import type { DirectCallMediaOptions } from './directCallTransport'
import { CALL_STATUS_POLL_MS, VisitorCallController, type VisitorCallSocket } from './visitorCallController'
import { VisitorSessionClient } from './visitorSessionClient'

// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const START = Date.parse('2026-12-17T12:00:00.000Z')
const SESSION_ID = 'call-1'
const CALL_ID = '0f8b2c1e-2222-4222-8222-222222222222'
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
}

function setup(options: { status?: () => Promise<unknown> } = {}) {
  const now = () => START
  const open = vi.fn(
    async (): Promise<VisitorSession> => ({
      visitorToken: 'vt-1',
      expiresAt: new Date(START + 20 * 60_000).toISOString(),
      condominium: { name: 'San Lorenzo' },
    }),
  )
  const session = new VisitorSessionClient('access-token', { open, redeem: vi.fn(), now })
  const response: VisitorCallStartResponse = { sessionId: SESSION_ID, sdpAnswer: 'v=0 answer', maxCallSeconds: 360 }
  const api = {
    start: vi.fn(async () => response),
    end: vi.fn(async () => undefined),
    status: vi.fn(options.status ?? (async () => ({ active: true, residentResponse: 'pending', visitId: 'v-1', entryRegistered: null }))),
    endOnUnload: vi.fn(),
  }
  const socket = new FakeSocket()
  const track = { kind: 'audio', stop: vi.fn(), addEventListener: vi.fn() }
  const microphone = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
  const voiceClose = vi.fn<(options?: LiveVoiceCloseOptions) => void>()
  const voiceMute = vi.fn()
  let callbacks: LiveVoiceCallbacks = {}
  const connectVoice = vi.fn(async (voiceOptions: LiveVoiceOptions<VisitorCallStartResponse>) => {
    callbacks = voiceOptions.callbacks ?? {}
    const negotiated = await voiceOptions.negotiate('v=0 offer')
    return { session: negotiated, close: voiceClose, muteOutgoing: voiceMute }
  })
  const media = { close: vi.fn(), resumePlayback: vi.fn(async () => true) }
  const mediaOptions: DirectCallMediaOptions[] = []
  const connectDirectMedia = vi.fn(async (opts: DirectCallMediaOptions) => {
    mediaOptions.push(opts)
    return media
  })
  const directCall = { signal: vi.fn(async () => 'v=0 answer'), end: vi.fn(async () => undefined) }
  const directAudio = document.createElement('audio')
  const controller = new VisitorCallController({
    session,
    api,
    socket,
    connectVoice,
    requestMicrophone: vi.fn(async () => microphone),
    onGone: vi.fn(),
    now,
    isPageVisible: () => true,
    startClosingAssist: () => null,
    directCall,
    connectDirectMedia,
  })
  return { controller, api, socket, track, voiceClose, voiceMute, media, mediaOptions, connectDirectMedia, directCall, directAudio, callbacks: () => callbacks }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

const ringing = { type: 'direct_call', sessionId: SESSION_ID, phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 }
const connected = { type: 'direct_call', sessionId: SESSION_ID, phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 }
const ended = (cause: string, requestPending: boolean) => ({ type: 'direct_call', sessionId: SESSION_ID, phase: 'ended', callId: CALL_ID, cause, requestPending })

async function startInDirectCall(context: ReturnType<typeof setup>) {
  await context.controller.start('A-303', null, context.directAudio)
  context.socket.emit(VOICE_EVENT, { type: 'awaiting_resident', sessionId: SESSION_ID, waiting: true })
  context.socket.emit(VOICE_EVENT, ringing)
  context.socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'handoff' })
  await flush()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('VisitorCallController: llamada directa con el residente', () => {
  it('ringing conecta WHIP/WHEP con el MISMO micrófono; el handoff cierra a Sofía sin terminar la llamada', async () => {
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    context.socket.emit(VOICE_EVENT, ringing)
    await flush()

    expect(context.controller.getState()).toMatchObject({ phase: 'live', direct: { phase: 'ringing', callId: CALL_ID } })
    expect(context.mediaOptions[0].microphoneTrack).toBe(context.track)
    expect(context.mediaOptions[0].audio).toBe(context.directAudio)
    await context.mediaOptions[0].signaling.publish('v=0 offer')
    await context.mediaOptions[0].signaling.listen('v=0 offer')
    expect(context.directCall.signal).toHaveBeenNthCalledWith(1, 'vt-1', SESSION_ID, 'whip', CALL_ID, 'v=0 offer')
    expect(context.directCall.signal).toHaveBeenNthCalledWith(2, 'vt-1', SESSION_ID, 'whep', CALL_ID, 'v=0 offer')

    context.socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'handoff' })
    await flush()
    // Solo la voz de Sofía: su par se cierra conservando el micrófono; la llamada sigue y no se llama a /end.
    expect(context.voiceClose).toHaveBeenCalledWith({ keepMicrophone: true })
    expect(context.track.stop).not.toHaveBeenCalled()
    expect(context.api.end).not.toHaveBeenCalled()
    expect(context.controller.getState()).toMatchObject({ phase: 'live', direct: { phase: 'ringing' } })
  })

  it('session.closed de Sofía tras el traspaso no termina la llamada', async () => {
    vi.useFakeTimers()
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    context.socket.emit(VOICE_EVENT, ringing)
    context.callbacks().onSessionClosed?.()
    context.socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'handoff' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(context.controller.getState().phase).toBe('live')
  })

  it('connected → hablando; el aviso de cierre de Sofía no aparece durante la llamada directa', async () => {
    const context = setup()
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, connected)
    context.socket.emit(VOICE_EVENT, { type: 'closing', sessionId: SESSION_ID, reason: 'silence', deadlineMs: 8_000, expectFarewell: false })
    const state = context.controller.getState()
    expect(state.direct).toMatchObject({ phase: 'connected', connectedAt: START })
    expect(state.closing).toBe(false)
  })

  it('entranceCamerasVisible del backend llega al estado (aviso a la visita) y no se apaga a mitad de llamada', async () => {
    vi.useFakeTimers()
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    context.socket.emit(VOICE_EVENT, { ...ringing, entranceCamerasVisible: true })
    expect(context.controller.getState().direct).toMatchObject({ phase: 'ringing', entranceCamerasVisible: true })
    context.socket.emit(VOICE_EVENT, { ...connected, entranceCamerasVisible: false })
    expect(context.controller.getState().direct).toMatchObject({ phase: 'connected', entranceCamerasVisible: true })
  })

  it('sin cámaras en el kiosco: entranceCamerasVisible false', async () => {
    vi.useFakeTimers()
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    context.socket.emit(VOICE_EVENT, ringing)
    expect(context.controller.getState().direct).toMatchObject({ entranceCamerasVisible: false })
  })

  it('Colgar durante la llamada directa cuelga SOLO esa conversación: la solicitud queda esperando', async () => {
    const context = setup()
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, connected)
    context.controller.hangUp()
    await flush()

    expect(context.directCall.end).toHaveBeenCalledWith('vt-1', SESSION_ID)
    expect(context.api.end).not.toHaveBeenCalled()
    expect(context.media.close).toHaveBeenCalled()
    // El micrófono ya no hace falta.
    expect(context.track.stop).toHaveBeenCalled()
    expect(context.controller.getState()).toMatchObject({
      phase: 'live',
      awaitingResident: true,
      direct: { phase: 'ended', cause: 'visitor_hangup', requestPending: true },
    })
  })

  it('ended con requestPending: espera la decisión; el resultado llega por visitor:response y termina la llamada', async () => {
    const context = setup()
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, connected)
    context.socket.emit(VOICE_EVENT, ended('resident_hangup', true))
    await flush()
    expect(context.controller.getState()).toMatchObject({ phase: 'live', awaitingResident: true, direct: { phase: 'ended', requestPending: true } })
    expect(context.api.end).not.toHaveBeenCalled()

    context.socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true, access: 'pedestrian' })
    await flush()
    expect(context.controller.getState()).toMatchObject({ phase: 'ended', outcome: 'admitted', access: 'pedestrian' })
    // Sofía ya no estaba: nadie llama a /voice/sessions/:id/end.
    expect(context.api.end).not.toHaveBeenCalled()
  })

  it('decisión durante la llamada: el ended(decided) cierra con el resultado', async () => {
    const context = setup()
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, connected)
    context.socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: false, timestamp: new Date().toISOString() })
    // La llamada directa sigue hasta que el backend la cierra.
    expect(context.controller.getState()).toMatchObject({ phase: 'live', decision: 'denied' })
    context.socket.emit(VOICE_EVENT, ended('decided', false))
    await flush()
    expect(context.controller.getState()).toMatchObject({ phase: 'ended', outcome: 'denied' })
    expect(context.media.close).toHaveBeenCalled()
  })

  it('pendiente tras cortar: /status de respaldo trae la decisión aunque el socket no la entregue', async () => {
    vi.useFakeTimers()
    const status = vi.fn(async (): Promise<unknown> => ({ active: true, residentResponse: 'pending', visitId: 'v-1', entryRegistered: null }))
    const context = setup({ status })
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, ended('connect_timeout', true))
    status.mockResolvedValue({ active: true, residentResponse: 'approved', visitId: 'v-1', entryRegistered: true })
    await vi.advanceTimersByTimeAsync(CALL_STATUS_POLL_MS * 2)
    expect(context.controller.getState()).toMatchObject({ phase: 'ended', outcome: 'admitted' })
  })

  it('pendiente tras cortar y la visita se va: Colgar ahora termina la sesión (/end)', async () => {
    const context = setup()
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, ended('visitor_hangup', true))
    context.controller.hangUp()
    await flush()
    expect(context.api.end).toHaveBeenCalledWith('vt-1', SESSION_ID, 'completed')
    expect(context.controller.getState()).toMatchObject({ phase: 'ended', outcome: 'hung-up' })
  })

  it('revisión H: al recibir ringing, Sofía deja de oír a la visita (replaceTrack vía muteOutgoing) sin detener el micrófono', async () => {
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    expect(context.voiceMute).not.toHaveBeenCalled()
    context.socket.emit(VOICE_EVENT, ringing)
    await flush()
    expect(context.voiceMute).toHaveBeenCalledTimes(1)
    expect(context.track.stop).not.toHaveBeenCalled()
    expect(context.voiceClose).not.toHaveBeenCalled()
  })

  it('revisión G: la llamada directa terminó ANTES del handoff -> el handoff detiene el micrófono (no lo conserva)', async () => {
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    context.socket.emit(VOICE_EVENT, ringing)
    await flush()
    context.socket.emit(VOICE_EVENT, ended('connect_timeout', true))
    await flush()
    // Antes del traspaso el micrófono es de la voz de Sofía: no se detiene todavía.
    expect(context.track.stop).not.toHaveBeenCalled()

    context.socket.emit(VOICE_EVENT, { type: 'call_ended', sessionId: SESSION_ID, reason: 'handoff' })
    await flush()
    expect(context.voiceClose).toHaveBeenCalledWith(undefined)
    expect(context.voiceClose).not.toHaveBeenCalledWith({ keepMicrophone: true })
    expect(context.track.stop).toHaveBeenCalled()
    expect(context.controller.getState()).toMatchObject({ phase: 'live', awaitingResident: true, direct: { phase: 'ended' } })
  })

  it('revisión G: con la llamada directa viva en el handoff conserva el micrófono y lo detiene al terminar la conversación', async () => {
    const context = setup()
    await startInDirectCall(context)
    expect(context.voiceClose).toHaveBeenCalledWith({ keepMicrophone: true })
    expect(context.track.stop).not.toHaveBeenCalled()
    context.socket.emit(VOICE_EVENT, connected)
    context.socket.emit(VOICE_EVENT, ended('resident_hangup', true))
    await flush()
    // Durante la espera de la decisión ya no hay micrófono abierto.
    expect(context.track.stop).toHaveBeenCalled()
  })

  it('revisión K: ended(decided) tras uno pendiente no rompe la espera; la decisión llega por visitor:response', async () => {
    const context = setup()
    await startInDirectCall(context)
    context.socket.emit(VOICE_EVENT, ended('visitor_hangup', true))
    context.socket.emit(VOICE_EVENT, ended('decided', false))
    await flush()
    expect(context.controller.getState()).toMatchObject({ phase: 'live', direct: { phase: 'ended', cause: 'decided', requestPending: false } })
    context.socket.emit(RESPONSE_EVENT, { sessionId: SESSION_ID, approved: true, entryRegistered: true, access: 'pedestrian' })
    await flush()
    expect(context.controller.getState()).toMatchObject({ phase: 'ended', outcome: 'admitted' })
  })

  it('un ringing de otra sesión o con datos inválidos se ignora', async () => {
    const context = setup()
    await context.controller.start('A-303', null, context.directAudio)
    context.socket.emit(VOICE_EVENT, { ...ringing, sessionId: 'otra' })
    context.socket.emit(VOICE_EVENT, { ...ringing, callId: '' })
    await flush()
    expect(context.controller.getState().direct).toBeNull()
    expect(context.connectDirectMedia).not.toHaveBeenCalled()
  })
})
