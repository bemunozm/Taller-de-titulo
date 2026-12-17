import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import {
  connectDirectCallMedia,
  DIRECT_CALL_PEER_RETRY_MS,
  DIRECT_CALL_STATS_INTERVAL_MS,
  DirectCallMediaError,
  isPeerNotReadyError,
  type DirectCallAudioActivity,
  type DirectCallMediaOptions,
} from './directCallTransport'

type StatsRow = Record<string, unknown>

/** `RTCPeerConnection` double: records transceivers and descriptions; the test drives state and stats. */
class FakePeer {
  static instances: FakePeer[] = []
  transceivers: Array<{ trackOrKind: unknown; init: unknown }> = []
  iceGatheringState: RTCIceGatheringState = 'gathering'
  connectionState: RTCPeerConnectionState = 'new'
  localDescription: { sdp: string } | null = null
  remoteDescription: { type: string; sdp?: string } | null = null
  onconnectionstatechange: (() => void) | null = null
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null
  closed = false
  stats: StatsRow[] = []
  private readonly listeners = new Map<string, Set<() => void>>()

  constructor() {
    FakePeer.instances.push(this)
  }

  addTransceiver(trackOrKind: unknown, init: unknown): void {
    this.transceivers.push({ trackOrKind, init })
  }

  async createOffer(): Promise<{ type: 'offer'; sdp: string }> {
    return { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' }
  }

  async setLocalDescription(offer: { sdp: string }): Promise<void> {
    // Gathering ends a moment later (no trickle: the offer must wait for it).
    setTimeout(() => {
      this.localDescription = { sdp: `${offer.sdp}a=candidate:1 1 udp 1 10.0.0.1 5000 typ host\r\n` }
      this.iceGatheringState = 'complete'
      this.listeners.get('icegatheringstatechange')?.forEach((listener) => listener())
    }, 50)
  }

  async setRemoteDescription(description: { type: string; sdp?: string }): Promise<void> {
    this.remoteDescription = description
  }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  async getStats(): Promise<Map<string, StatsRow>> {
    return new Map(this.stats.map((row, index) => [String(index), row]))
  }

  close(): void {
    this.closed = true
  }

  setState(state: RTCPeerConnectionState): void {
    this.connectionState = state
    this.onconnectionstatechange?.()
  }
}

function fakeAudio() {
  return {
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    srcObject: null as unknown,
  }
}

const MIC_TRACK = { kind: 'audio', id: 'mic' } as unknown as MediaStreamTrack

function setup(overrides: Partial<DirectCallMediaOptions> = {}) {
  const audio = fakeAudio()
  const publish = vi.fn(async (offer: string) => `v=0 answer-for-${offer.length}`)
  const listen = vi.fn<(offer: string) => Promise<string>>(async () => 'v=0 listen-answer')
  const options: DirectCallMediaOptions = {
    microphoneTrack: MIC_TRACK,
    audio: audio as unknown as HTMLAudioElement,
    signaling: { publish, listen },
    createPeer: () => new FakePeer() as unknown as RTCPeerConnection,
    ...overrides,
  }
  return { audio, publish, listen, options }
}

const peerNotReady = () => new ApiError('El otro lado todavía no se conecta', 409, null, null, false, 'peer_not_ready')

beforeEach(() => {
  vi.useFakeTimers()
  FakePeer.instances = []
  vi.stubGlobal('MediaStream', class {
    readonly tracks: unknown[]
    constructor(tracks: unknown[] = []) {
      this.tracks = tracks
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('connectDirectCallMedia', () => {
  it('publica el micrófono (sendonly) y escucha al otro lado (recvonly), con la oferta completa de candidatos', async () => {
    const { options, publish, listen } = setup()
    const connecting = connectDirectCallMedia(options)
    await vi.advanceTimersByTimeAsync(100)
    const media = await connecting

    const [publisher, listener] = FakePeer.instances
    expect(publisher.transceivers).toEqual([{ trackOrKind: MIC_TRACK, init: { direction: 'sendonly' } }])
    expect(listener.transceivers).toEqual([{ trackOrKind: 'audio', init: { direction: 'recvonly' } }])
    // Sin trickle: lo que viaja es la descripción local tras reunir los candidatos.
    expect(publish.mock.calls[0][0]).toContain('a=candidate:')
    expect(listen.mock.calls[0][0]).toContain('a=candidate:')
    expect(publish.mock.calls[0][0].startsWith('v=0')).toBe(true)
    expect(publisher.remoteDescription).toEqual({ type: 'answer', sdp: expect.stringMatching(/^v=0 answer-for-/) })
    expect(listener.remoteDescription).toEqual({ type: 'answer', sdp: 'v=0 listen-answer' })
    media.close()
  })

  it('reproduce el audio remoto al llegar el track y avisa si el navegador lo bloquea', async () => {
    const onPlaybackBlocked = vi.fn()
    const { options, audio } = setup({ onPlaybackBlocked })
    audio.play.mockRejectedValueOnce(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
    const connecting = connectDirectCallMedia(options)
    await vi.advanceTimersByTimeAsync(100)
    const media = await connecting

    const listener = FakePeer.instances[1]
    listener.ontrack?.({ streams: [], track: { kind: 'audio' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(audio.srcObject).not.toBeNull()
    expect(audio.play).toHaveBeenCalledTimes(1)
    expect(onPlaybackBlocked).toHaveBeenCalledTimes(1)

    await expect(media.resumePlayback()).resolves.toBe(true)
    media.close()
  })

  it('reintenta WHEP cada segundo mientras el otro lado no publica (409 peer_not_ready), con la misma oferta', async () => {
    const { options, listen } = setup()
    listen.mockRejectedValueOnce(peerNotReady()).mockRejectedValueOnce(peerNotReady())
    const connecting = connectDirectCallMedia(options)
    await vi.advanceTimersByTimeAsync(100)
    expect(listen).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(DIRECT_CALL_PEER_RETRY_MS)
    expect(listen).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(DIRECT_CALL_PEER_RETRY_MS)
    const media = await connecting

    expect(listen).toHaveBeenCalledTimes(3)
    expect(new Set(listen.mock.calls.map((call) => call[0])).size).toBe(1)
    expect(FakePeer.instances[1].remoteDescription?.sdp).toBe('v=0 listen-answer')
    media.close()
  })

  it('deja de reintentar al vencer la ventana de conexión: rechaza con timeout y cierra ambos peers', async () => {
    const { options, listen } = setup({ connectTimeoutMs: 3_000 })
    listen.mockRejectedValue(peerNotReady())
    const connecting = connectDirectCallMedia(options)
    const outcome = expect(connecting).rejects.toMatchObject({ kind: 'timeout' })
    await vi.advanceTimersByTimeAsync(5_000)
    await outcome
    expect(listen.mock.calls.length).toBeLessThanOrEqual(4)
    expect(FakePeer.instances.every((peer) => peer.closed)).toBe(true)
  })

  it('un 409 que no es peer_not_ready (llamada terminada) rechaza con ended; un 502 con failed', async () => {
    const ended = setup()
    ended.publish.mockRejectedValueOnce(new ApiError('La llamada directa ya terminó o no existe', 409))
    const first = connectDirectCallMedia(ended.options)
    const firstOutcome = expect(first).rejects.toMatchObject({ kind: 'ended' })
    await vi.advanceTimersByTimeAsync(100)
    await firstOutcome

    FakePeer.instances = []
    const failed = setup()
    failed.listen.mockRejectedValueOnce(new ApiError('No se pudo conectar el audio de la llamada', 502))
    const second = connectDirectCallMedia(failed.options)
    const secondOutcome = expect(second).rejects.toBeInstanceOf(DirectCallMediaError)
    await vi.advanceTimersByTimeAsync(100)
    await secondOutcome
    await expect(second).rejects.toMatchObject({ kind: 'failed' })
    expect(FakePeer.instances.every((peer) => peer.closed)).toBe(true)
  })

  it('cancelar con la señal corta los reintentos y cierra todo', async () => {
    const abort = new AbortController()
    const { options, listen, audio } = setup({ signal: abort.signal })
    listen.mockRejectedValue(peerNotReady())
    const connecting = connectDirectCallMedia(options)
    const outcome = expect(connecting).rejects.toMatchObject({ kind: 'aborted' })
    await vi.advanceTimersByTimeAsync(1_200)
    abort.abort()
    await vi.advanceTimersByTimeAsync(10)
    await outcome
    const callsAtAbort = listen.mock.calls.length
    await vi.advanceTimersByTimeAsync(5_000)
    expect(listen.mock.calls.length).toBe(callsAtAbort)
    expect(FakePeer.instances.every((peer) => peer.closed)).toBe(true)
    expect(audio.pause).toHaveBeenCalled()
  })

  it('close es idempotente y nunca detiene el micrófono (es de quien lo pidió)', async () => {
    const stop = vi.fn()
    const track = { kind: 'audio', stop } as unknown as MediaStreamTrack
    const { options } = setup({ microphoneTrack: track })
    const connecting = connectDirectCallMedia(options)
    await vi.advanceTimersByTimeAsync(100)
    const media = await connecting
    media.close()
    media.close()
    expect(FakePeer.instances.every((peer) => peer.closed)).toBe(true)
    expect(stop).not.toHaveBeenCalled()
  })

  it('informa el estado combinado de los dos peers', async () => {
    const onConnectionStateChange = vi.fn()
    const { options } = setup({ onConnectionStateChange })
    const connecting = connectDirectCallMedia(options)
    await vi.advanceTimersByTimeAsync(100)
    const media = await connecting
    const [publisher, listener] = FakePeer.instances
    publisher.setState('connected')
    expect(onConnectionStateChange).toHaveBeenLastCalledWith('connecting')
    listener.setState('connected')
    expect(onConnectionStateChange).toHaveBeenLastCalledWith('connected')
    listener.setState('failed')
    expect(onConnectionStateChange).toHaveBeenLastCalledWith('failed')
    media.close()
  })

  it('con getStats sabe si llega audio del otro lado y quién habla', async () => {
    const activity: DirectCallAudioActivity[] = []
    const { options } = setup({ onActivity: (next) => activity.push(next) })
    const connecting = connectDirectCallMedia(options)
    await vi.advanceTimersByTimeAsync(100)
    const media = await connecting
    const [publisher, listener] = FakePeer.instances

    listener.stats = [{ type: 'inbound-rtp', kind: 'audio', bytesReceived: 100, audioLevel: 0 }]
    await vi.advanceTimersByTimeAsync(DIRECT_CALL_STATS_INTERVAL_MS)
    expect(activity).toEqual([])

    listener.stats = [{ type: 'inbound-rtp', kind: 'audio', bytesReceived: 900, audioLevel: 0.2 }]
    publisher.stats = [{ type: 'media-source', kind: 'audio', audioLevel: 0.001 }]
    await vi.advanceTimersByTimeAsync(DIRECT_CALL_STATS_INTERVAL_MS)
    expect(activity.at(-1)).toEqual({ remoteFlowing: true, remoteSpeaking: true, localSpeaking: false })

    // Sin bytes nuevos por más de 2 s: deja de oírse.
    listener.stats = [{ type: 'inbound-rtp', kind: 'audio', bytesReceived: 900, audioLevel: 0 }]
    await vi.advanceTimersByTimeAsync(3_000)
    expect(activity.at(-1)).toEqual({ remoteFlowing: false, remoteSpeaking: false, localSpeaking: false })
    media.close()
  })
})

describe('isPeerNotReadyError', () => {
  it('reconoce solo el 409 con code peer_not_ready', () => {
    expect(isPeerNotReadyError(peerNotReady())).toBe(true)
    expect(isPeerNotReadyError(new ApiError('x', 409))).toBe(false)
    expect(isPeerNotReadyError(new ApiError('x', 404, null, null, false, 'peer_not_ready'))).toBe(false)
    expect(isPeerNotReadyError(new Error('x'))).toBe(false)
  })
})
