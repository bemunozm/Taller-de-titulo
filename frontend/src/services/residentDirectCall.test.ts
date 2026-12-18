import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectCallStartResponse } from '@/helpers/directCall'
import { ApiError } from '@/helpers/httpErrors'
import { DirectCallMediaError, type DirectCallMediaOptions } from './directCallTransport'
import { classifyStartConflict, ResidentDirectCallStore, type ResidentDirectCallDeps } from './residentDirectCall'

vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const SESSION = 'session-1'
const CALL = '0f8b2c1e-1111-4111-8111-111111111111'
const STARTED: DirectCallStartResponse = {
  sessionId: SESSION,
  callId: CALL,
  side: 'resident',
  phase: 'ringing',
  connectTimeoutMs: 30_000,
  maxDurationMs: 180_000,
  entranceCameras: [],
}

function fakeMicrophone() {
  const track = { kind: 'audio', stop: vi.fn() }
  return { stream: { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream, track }
}

function setup(overrides: Partial<ResidentDirectCallDeps> = {}) {
  const mic = fakeMicrophone()
  const media = { close: vi.fn(), resumePlayback: vi.fn(async () => true) }
  const mediaOptions: DirectCallMediaOptions[] = []
  const api = {
    start: vi.fn(async () => STARTED),
    signal: vi.fn(async () => 'v=0 answer'),
    end: vi.fn(async () => true),
  }
  const deps: ResidentDirectCallDeps = {
    api,
    requestMicrophone: vi.fn(async () => mic.stream),
    connectMedia: vi.fn(async (options: DirectCallMediaOptions) => {
      mediaOptions.push(options)
      return media
    }),
    isSupported: () => true,
    now: () => 1_000,
    ...overrides,
  }
  const store = new ResidentDirectCallStore(deps)
  const audio = { play: vi.fn(async () => undefined), pause: vi.fn(), srcObject: null } as unknown as HTMLAudioElement
  store.attachAudio(audio)
  return { store, api, mic, media, mediaOptions, deps, audio }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ResidentDirectCallStore', () => {
  it('flujo feliz: micrófono, toma la llamada, WHIP/WHEP con su callId, conectada y terminada por el backend', async () => {
    const { store, api, mediaOptions, media, mic, audio } = setup()
    await store.start(SESSION)

    // El audio se activa en el mismo toque (iOS) y el micrófono se pide ANTES de tomar la llamada.
    expect(audio.play).toHaveBeenCalled()
    expect(api.start).toHaveBeenCalledWith(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'ringing', sessionId: SESSION, callId: CALL })
    expect(mediaOptions[0].microphoneTrack).toBe(mic.track)
    await mediaOptions[0].signaling.publish('v=0 offer')
    await mediaOptions[0].signaling.listen('v=0 offer')
    expect(api.signal).toHaveBeenNthCalledWith(1, SESSION, 'whip', CALL, 'v=0 offer')
    expect(api.signal).toHaveBeenNthCalledWith(2, SESSION, 'whep', CALL, 'v=0 offer')

    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'connected', answeredByYou: true })
    expect(store.getState()).toMatchObject({ phase: 'connected', connectedAt: 1_000 })

    mediaOptions[0].onActivity?.({ remoteFlowing: true, remoteSpeaking: true, localSpeaking: false })
    expect(store.getState().activity.remoteSpeaking).toBe(true)

    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'ended', answeredByYou: true, cause: 'visitor_hangup' })
    expect(store.getState()).toMatchObject({ phase: 'ended', cause: 'visitor_hangup' })
    expect(media.close).toHaveBeenCalled()
    expect(mic.track.stop).toHaveBeenCalled()
  })

  it('otro residente la tomó (409): no conecta nada y suelta el micrófono', async () => {
    const { store, mic, deps } = setup({
      api: {
        start: vi.fn(async () => {
          throw new ApiError('Otro residente ya tomó la llamada con esta visita', 409, null, null, false, 'direct_call_taken')
        }),
        signal: vi.fn(),
        end: vi.fn(),
      },
    })
    await store.start(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'failed', problem: 'taken' })
    expect(deps.connectMedia).not.toHaveBeenCalled()
    expect(mic.track.stop).toHaveBeenCalled()
  })

  it('distingue los 409 por su code estable (el mensaje no cuenta)', () => {
    expect(classifyStartConflict('direct_call_taken', 'cualquiera')).toBe('taken')
    expect(classifyStartConflict('visitor_gone', 'Otro residente')).toBe('visitor-gone')
    expect(classifyStartConflict('request_not_waiting', 'Otro residente')).toBe('not-waiting')
    // El mismo residente que ya habló: nunca "otro residente".
    expect(classifyStartConflict('direct_call_taken', 'Otro residente ya tomó la llamada', true)).toBe('already-talked')
    expect(classifyStartConflict('direct_call_taken', 'Ya hablaste con esta visita')).toBe('already-talked')
  })

  it('sin code (backend anterior): el mensaje es solo el respaldo', () => {
    expect(classifyStartConflict(null, 'Otro residente ya tomó la llamada con esta visita')).toBe('taken')
    expect(classifyStartConflict(null, 'La visita ya no está en la llamada: no se puede hablar con ella ahora')).toBe('visitor-gone')
    expect(classifyStartConflict(null, 'La solicitud ya no está esperando una respuesta')).toBe('not-waiting')
    expect(classifyStartConflict('otro_codigo', 'algo raro')).toBe('not-waiting')
  })

  it('el mismo residente vuelve a tocar Hablar tras colgar: already-talked', async () => {
    const { store, api } = setup()
    await store.start(SESSION)
    store.hangUp()
    api.start.mockRejectedValueOnce(new ApiError('Otro residente ya tomó la llamada con esta visita', 409, null, null, false, 'direct_call_taken'))
    await store.start(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'failed', problem: 'already-talked' })
  })

  it('ended con answeredByYou mientras aún está en starting: suelta el micrófono y no conecta medios tarde', async () => {
    let resolveStart: (value: DirectCallStartResponse) => void = () => undefined
    const { store, api, mic, deps } = setup()
    api.start.mockImplementationOnce(
      () =>
        new Promise<DirectCallStartResponse>((resolve) => {
          resolveStart = resolve
        }),
    )
    const starting = store.start(SESSION)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState().phase).toBe('starting')

    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'ended', answeredByYou: true, cause: 'voice_gone' })
    expect(store.getState()).toMatchObject({ phase: 'ended', cause: 'voice_gone' })
    expect(mic.track.stop).toHaveBeenCalled()

    resolveStart(STARTED)
    await starting
    // La respuesta tardía no revive la llamada: se avisa el fin (idempotente) y no se conectan medios.
    expect(store.getState()).toMatchObject({ phase: 'ended', cause: 'voice_gone' })
    expect(deps.connectMedia).not.toHaveBeenCalled()
    expect(api.end).toHaveBeenCalledWith(SESSION)
  })

  it('ended sin decisión guarda cuánto espera aún la solicitud (pendingDecisionMs)', async () => {
    const { store } = setup()
    await store.start(SESSION)
    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'ended', answeredByYou: true, cause: 'visitor_hangup', pendingDecisionMs: 90_000 })
    expect(store.getState()).toMatchObject({ phase: 'ended', cause: 'visitor_hangup', pendingDecisionMs: 90_000 })
  })

  it('micrófono denegado: no toma la llamada (otro residente aún puede)', async () => {
    const { store, api } = setup({
      requestMicrophone: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
      }),
    })
    await store.start(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'failed', problem: 'mic-denied' })
    expect(api.start).not.toHaveBeenCalled()
  })

  it('si el audio no conecta (red que bloquea UDP) cuelga para no dejar esperando a la visita', async () => {
    const { store, api, mic } = setup({
      connectMedia: vi.fn(async () => {
        throw new DirectCallMediaError('timeout')
      }),
    })
    await store.start(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'ended', problem: 'connect-failed' })
    expect(api.end).toHaveBeenCalledWith(SESSION)
    expect(mic.track.stop).toHaveBeenCalled()
  })

  it('colgar: avisa al backend, cierra medios y deja la solicitud pendiente (fin con resident_hangup)', async () => {
    const { store, api, media } = setup()
    await store.start(SESSION)
    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'connected', answeredByYou: true })
    store.hangUp()
    expect(api.end).toHaveBeenCalledWith(SESSION)
    expect(media.close).toHaveBeenCalled()
    expect(store.getState()).toMatchObject({ phase: 'ended', cause: 'resident_hangup' })
    // El `ended` del backend llega después y no cambia nada más.
    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'ended', answeredByYou: true, cause: 'resident_hangup' })
    expect(store.getState().phase).toBe('ended')
  })

  it('decidir dentro de la llamada cierra los medios al instante (el backend la termina con decided)', async () => {
    const { store, media, api } = setup()
    await store.start(SESSION)
    store.afterDecision(SESSION)
    expect(media.close).toHaveBeenCalled()
    expect(api.end).not.toHaveBeenCalled()
    expect(store.getState().phase).toBe('idle')
  })

  it('los eventos de otra sesión, de otra llamada o de otro residente no cambian nada', async () => {
    const { store } = setup()
    await store.start(SESSION)
    store.handleEvent({ sessionId: 'other', callId: CALL, phase: 'connected', answeredByYou: true })
    store.handleEvent({ sessionId: SESSION, callId: 'other-call', phase: 'connected', answeredByYou: true })
    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'ended', answeredByYou: false, cause: 'decided' })
    expect(store.getState().phase).toBe('ringing')
  })

  it('a los 3 min sin el aviso del backend cuelga solo (tope)', async () => {
    const { store, api } = setup()
    await store.start(SESSION)
    store.handleEvent({ sessionId: SESSION, callId: CALL, phase: 'connected', answeredByYou: true })
    await vi.advanceTimersByTimeAsync(180_000 + 10_000)
    expect(api.end).toHaveBeenCalledWith(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'ended', cause: 'max_duration' })
  })

  it('guarda las cámaras de la entrada que trae "Hablar" (las ve solo mientras la llamada vive)', async () => {
    const cameras = [
      { id: 'cam-acceso', name: 'Acceso' },
      { id: 'cam-exterior', name: 'Exterior' },
    ]
    const { store } = setup({
      api: {
        start: vi.fn(async () => ({ ...STARTED, entranceCameras: cameras })),
        signal: vi.fn(async () => 'v=0 answer'),
        end: vi.fn(async () => true),
      },
    })
    expect(store.getState().entranceCameras).toEqual([])
    await store.start(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'ringing', entranceCameras: cameras })
    store.reset()
    expect(store.getState().entranceCameras).toEqual([])
  })

  it('solo una llamada a la vez', async () => {
    const { store, api } = setup()
    await store.start(SESSION)
    await store.start('session-2')
    expect(api.start).toHaveBeenCalledTimes(1)
  })

  it('sin WebRTC lo dice y no pide nada', async () => {
    const { store, api, deps } = setup({ isSupported: () => false })
    await store.start(SESSION)
    expect(store.getState()).toMatchObject({ phase: 'failed', problem: 'unsupported' })
    expect(deps.requestMicrophone).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
  })
})
