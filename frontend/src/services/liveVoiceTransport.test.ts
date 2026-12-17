import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIVE_VOICE_EVENTS_CHANNEL,
  LIVE_VOICE_MAX_TRANSCRIPT_DELTA_LENGTH,
  LIVE_VOICE_SPEECH_IDLE_MS,
  connectLiveVoice,
  requestKioskMicrophone,
  type LiveVoiceCallbacks,
} from './liveVoiceTransport'

class FakeChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null
  close = vi.fn()
  emit(event: unknown): void {
    this.onmessage?.({ data: typeof event === 'string' ? event : JSON.stringify(event) })
  }
}

class FakePeer {
  static instances: FakePeer[] = []
  connectionState: RTCPeerConnectionState = 'new'
  onconnectionstatechange: (() => void) | null = null
  ontrack: ((event: unknown) => void) | null = null
  localDescription: { sdp: string } | null = null
  channels: Array<{ label: string; channel: FakeChannel }> = []
  senders: Array<{ track: unknown; replaceTrack: ReturnType<typeof vi.fn> }> = []
  addTrack = vi.fn((track: unknown) => {
    const sender = {
      track,
      replaceTrack: vi.fn(async (next: unknown) => {
        sender.track = next
      }),
    }
    this.senders.push(sender)
    return sender
  })
  getSenders = () => this.senders
  close = vi.fn()
  setRemoteDescription = vi.fn(async () => undefined)
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'v=0 m=audio' }))
  setLocalDescription = vi.fn(async (offer: { sdp: string }) => {
    this.localDescription = { sdp: offer.sdp }
  })
  createDataChannel = vi.fn((label: string) => {
    const channel = new FakeChannel()
    this.channels.push({ label, channel })
    return channel
  })
  constructor() {
    FakePeer.instances.push(this)
  }
}

class FakeAudio {
  static instances: FakeAudio[] = []
  autoplay = false
  srcObject: unknown = null
  pause = vi.fn()
  play = vi.fn(async () => undefined)
  constructor() {
    FakeAudio.instances.push(this)
  }
}

function fakeMic() {
  const track = { stop: vi.fn() }
  return { stream: { getTracks: () => [track] } as unknown as MediaStream, track }
}

const NEGOTIATION = { sdpAnswer: 'v=0 answer', sessionId: 'live-1', maxCallSeconds: 300 }

beforeEach(() => {
  FakePeer.instances = []
  FakeAudio.instances = []
  vi.stubGlobal('RTCPeerConnection', FakePeer)
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal('MediaStream', class {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function connect(callbacks: LiveVoiceCallbacks = {}, negotiate = vi.fn(async () => NEGOTIATION)) {
  const mic = fakeMic()
  const promise = connectLiveVoice({ microphone: mic.stream, negotiate, callbacks, startTimeoutMs: 1_000 })
  // Deja correr createOffer/setLocalDescription/negotiate/setRemoteDescription.
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
  const peer = FakePeer.instances[0]
  const channel = peer.channels[0].channel
  return { promise, peer, channel, mic, negotiate }
}

describe('liveVoiceTransport', () => {
  it('muteOutgoing deja de enviarle el micrófono a Sofía con replaceTrack(null), sin detener ni deshabilitar la pista', async () => {
    const { promise, peer, channel, mic } = await connect()
    channel.emit({ type: 'session.started' })
    const connection = await promise
    const enabledTrack = mic.track as { stop: ReturnType<typeof vi.fn>; enabled?: boolean }

    connection.muteOutgoing?.()
    await Promise.resolve()

    expect(peer.senders[0].replaceTrack).toHaveBeenCalledWith(null)
    expect(peer.senders[0].track).toBeNull()
    expect(mic.track.stop).not.toHaveBeenCalled()
    expect(enabledTrack.enabled).toBeUndefined()
    // Idempotente: un emisor ya vacío no se vuelve a tocar.
    connection.muteOutgoing?.()
    expect(peer.senders[0].replaceTrack).toHaveBeenCalledTimes(1)
    // Tras cerrar, no hace nada.
    connection.close({ keepMicrophone: true })
    connection.muteOutgoing?.()
    expect(peer.senders[0].replaceTrack).toHaveBeenCalledTimes(1)
  })

  it('crea el data channel oai-events antes del offer, agrega el micrófono y envía el offer al backend', async () => {
    const { promise, peer, channel, mic, negotiate } = await connect()
    expect(peer.channels[0].label).toBe(LIVE_VOICE_EVENTS_CHANNEL)
    expect(peer.createDataChannel.mock.invocationCallOrder[0]).toBeLessThan(
      peer.createOffer.mock.invocationCallOrder[0],
    )
    expect(peer.addTrack).toHaveBeenCalledWith(mic.track, mic.stream)
    expect(negotiate).toHaveBeenCalledWith('v=0 m=audio')
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'v=0 answer' })

    channel.emit({ type: 'session.started', session: { id: 'live_u2_x' } })
    const connection = await promise
    expect(connection.session).toEqual(NEGOTIATION)
  })

  it('con `audio` suena en ese elemento (kiosco virtual) y no crea uno propio', async () => {
    const own = new FakeAudio()
    FakeAudio.instances = []
    const mic = fakeMic()
    const promise = connectLiveVoice({
      microphone: mic.stream,
      negotiate: vi.fn(async () => NEGOTIATION),
      startTimeoutMs: 1_000,
      audio: own as unknown as HTMLAudioElement,
    })
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    const peer = FakePeer.instances[0]
    const stream = { id: 'remote' }
    peer.ontrack?.({ streams: [stream], track: {} })
    expect(FakeAudio.instances).toHaveLength(0)
    expect(own.srcObject).toBe(stream)
    expect(own.play).toHaveBeenCalled()
    peer.channels[0].channel.emit({ type: 'session.started' })
    const connection = await promise
    connection.close()
    expect(own.pause).toHaveBeenCalled()
    expect(own.srcObject).toBeNull()
  })

  it('avisa con onAudioPlaybackBlocked solo si el navegador bloqueó la reproducción (NotAllowedError)', async () => {
    const onAudioPlaybackBlocked = vi.fn()
    const { promise, peer, channel } = await connect({ onAudioPlaybackBlocked })
    const audio = FakeAudio.instances[0]
    audio.play.mockRejectedValueOnce(Object.assign(new Error('interrupted'), { name: 'AbortError' }))
    peer.ontrack?.({ streams: [{ id: 'a' }], track: {} })
    await Promise.resolve()
    await Promise.resolve()
    expect(onAudioPlaybackBlocked).not.toHaveBeenCalled()

    audio.play.mockRejectedValueOnce(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
    peer.ontrack?.({ streams: [{ id: 'b' }], track: {} })
    await Promise.resolve()
    await Promise.resolve()
    expect(onAudioPlaybackBlocked).toHaveBeenCalledTimes(1)
    channel.emit({ type: 'session.started' })
    await promise
  })

  it('no envía session.start: el navegador solo espera session.started', async () => {
    const { promise, channel } = await connect()
    const send = vi.fn()
    Object.assign(channel, { send })
    channel.emit({ type: 'session.started' })
    await promise
    expect(send).not.toHaveBeenCalled()
  })

  it('onStarted se llama una sola vez aunque session.started se repita (el sideband reemite)', async () => {
    const onStarted = vi.fn()
    const { promise, channel } = await connect({ onStarted })
    channel.emit({ type: 'session.started' })
    channel.emit({ type: 'session.started' })
    await promise
    expect(onStarted).toHaveBeenCalledTimes(1)
  })

  it('reproduce el track remoto en un <audio> autoplay', async () => {
    const { promise, peer, channel } = await connect()
    const stream = { id: 'remote' }
    peer.ontrack?.({ streams: [stream], track: {} })
    expect(FakeAudio.instances[0].autoplay).toBe(true)
    expect(FakeAudio.instances[0].srcObject).toBe(stream)
    expect(FakeAudio.instances[0].play).toHaveBeenCalled()
    channel.emit({ type: 'session.started' })
    await promise
  })

  it('traduce los deltas de transcripción a actividad y vuelve a idle sin deltas', async () => {
    vi.useFakeTimers()
    const onActivity = vi.fn()
    const { promise, channel } = await connect({ onActivity })
    channel.emit({ type: 'session.started' })
    await promise

    channel.emit({ type: 'session.input_transcript.delta', delta: 'ho' })
    expect(onActivity).toHaveBeenLastCalledWith('listening')
    channel.emit({ type: 'session.output_transcript.delta', delta: 'Hola' })
    expect(onActivity).toHaveBeenLastCalledWith('speaking')
    vi.advanceTimersByTime(LIVE_VOICE_SPEECH_IDLE_MS)
    expect(onActivity).toHaveBeenLastCalledWith('idle')
  })

  it('entrega cada delta de transcripción con su hablante, tal cual (sin recortar espacios)', async () => {
    const onTranscriptDelta = vi.fn()
    const { promise, channel } = await connect({ onTranscriptDelta })
    channel.emit({ type: 'session.started' })
    await promise

    channel.emit({ type: 'session.input_transcript.delta', delta: ' hola ', start_ms: 0, end_ms: 400 })
    channel.emit({ type: 'session.output_transcript.delta', delta: 'Buenas' })

    expect(onTranscriptDelta).toHaveBeenNthCalledWith(1, { speaker: 'visitor', delta: ' hola ', startMs: 0, endMs: 400 })
    expect(onTranscriptDelta).toHaveBeenNthCalledWith(2, { speaker: 'agent', delta: 'Buenas' })
  })

  it('valida start_ms/end_ms: sin marcas válidas entrega solo hablante y delta; end faltante o menor cae a start', async () => {
    const onTranscriptDelta = vi.fn()
    const { promise, channel } = await connect({ onTranscriptDelta })
    channel.emit({ type: 'session.started' })
    await promise

    channel.emit({ type: 'session.input_transcript.delta', delta: 'a', start_ms: '5', end_ms: 9 })
    channel.emit({ type: 'session.input_transcript.delta', delta: 'b', start_ms: -1, end_ms: 9 })
    channel.emit({ type: 'session.input_transcript.delta', delta: 'c', start_ms: 100 })
    channel.emit({ type: 'session.output_transcript.delta', delta: 'd', start_ms: 100, end_ms: 50 })

    expect(onTranscriptDelta.mock.calls.map(([arg]) => arg)).toEqual([
      { speaker: 'visitor', delta: 'a' },
      { speaker: 'visitor', delta: 'b' },
      { speaker: 'visitor', delta: 'c', startMs: 100, endMs: 100 },
      { speaker: 'agent', delta: 'd', startMs: 100, endMs: 100 },
    ])
  })

  it('descarta deltas inválidos (sin texto, no string o vacíos) y acota los larguísimos', async () => {
    const onTranscriptDelta = vi.fn()
    const onActivity = vi.fn()
    const { promise, channel } = await connect({ onTranscriptDelta, onActivity })
    channel.emit({ type: 'session.started' })
    await promise

    channel.emit({ type: 'session.input_transcript.delta' })
    channel.emit({ type: 'session.input_transcript.delta', delta: 42 })
    channel.emit({ type: 'session.output_transcript.delta', delta: '' })
    channel.emit({ type: 'session.output_transcript.delta', delta: { text: 'x' } })
    expect(onTranscriptDelta).not.toHaveBeenCalled()

    channel.emit({ type: 'session.input_transcript.delta', delta: 'x'.repeat(LIVE_VOICE_MAX_TRANSCRIPT_DELTA_LENGTH + 100) })
    expect(onTranscriptDelta).toHaveBeenCalledTimes(1)
    expect(onTranscriptDelta.mock.calls[0][0].delta).toHaveLength(LIVE_VOICE_MAX_TRANSCRIPT_DELTA_LENGTH)
  })

  it('tras close() ya no entrega transcripción', async () => {
    const onTranscriptDelta = vi.fn()
    const { promise, channel } = await connect({ onTranscriptDelta })
    channel.emit({ type: 'session.started' })
    const connection = await promise
    connection.close()

    channel.onmessage?.({ data: JSON.stringify({ type: 'session.input_transcript.delta', delta: 'tarde' }) })
    expect(onTranscriptDelta).not.toHaveBeenCalled()
  })

  it('reporta cambios de estado de la conexión y errores del servidor; ignora mensajes inválidos', async () => {
    const onConnectionStateChange = vi.fn()
    const onError = vi.fn()
    const onSessionClosed = vi.fn()
    const { promise, peer, channel } = await connect({ onConnectionStateChange, onError, onSessionClosed })
    channel.emit({ type: 'session.started' })
    await promise

    peer.connectionState = 'failed'
    peer.onconnectionstatechange?.()
    expect(onConnectionStateChange).toHaveBeenCalledWith('failed')

    channel.emit('no es json')
    channel.emit({ foo: 'bar' })
    channel.emit({ type: 'error', error: { message: 'boom', code: 'rate_limit' } })
    channel.emit({ type: 'session.closed', reason: 'close_requested' })
    expect(onError).toHaveBeenCalledTimes(1)
    // Solo el code acotado; el mensaje crudo del servidor nunca sale del transporte.
    expect(onError).toHaveBeenCalledWith('rate_limit')
    expect(onSessionClosed).toHaveBeenCalledTimes(1)
  })

  it('un error sin code o con code larguísimo no filtra el mensaje', async () => {
    const onError = vi.fn()
    const { promise, channel } = await connect({ onError })
    channel.emit({ type: 'session.started' })
    await promise

    channel.emit({ type: 'error', error: { message: 'sk-proj-secreto interno' } })
    channel.emit({ type: 'error', message: 'otro detalle', code: 'x'.repeat(500) })

    expect(onError).toHaveBeenNthCalledWith(1, null)
    expect(onError).toHaveBeenNthCalledWith(2, 'x'.repeat(64))
  })

  it('un abort durante la espera de session.started cierra peer y micrófono y rechaza al instante', async () => {
    const mic = fakeMic()
    const controller = new AbortController()
    const promise = connectLiveVoice({
      microphone: mic.stream,
      negotiate: vi.fn(async () => NEGOTIATION),
      startTimeoutMs: 20_000,
      signal: controller.signal,
    })
    const settled = promise.then(
      () => 'ok',
      (error: Error) => error.message,
    )
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
    const peer = FakePeer.instances[0]
    expect(peer.close).not.toHaveBeenCalled()

    controller.abort()

    await expect(settled).resolves.toBe('Conexión de voz cancelada')
    expect(peer.close).toHaveBeenCalled()
    expect(mic.track.stop).toHaveBeenCalled()
  })

  it('close() es idempotente y libera canal, micrófono, audio y peer', async () => {
    const { promise, peer, channel, mic } = await connect()
    channel.emit({ type: 'session.started' })
    const connection = await promise

    connection.close()
    connection.close()
    expect(channel.close).toHaveBeenCalledTimes(1)
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
    expect(peer.close).toHaveBeenCalledTimes(1)
    expect(FakeAudio.instances[0].pause).toHaveBeenCalledTimes(1)
  })

  it('si el backend rechaza el offer (p. ej. 409), libera todo y propaga el error', async () => {
    const failure = new Error('409')
    const mic = fakeMic()
    await expect(
      connectLiveVoice({ microphone: mic.stream, negotiate: async () => Promise.reject(failure) }),
    ).rejects.toBe(failure)
    expect(mic.track.stop).toHaveBeenCalled()
    expect(FakePeer.instances[0].close).toHaveBeenCalled()
  })

  it('sin session.started en el plazo, rechaza y libera todo', async () => {
    vi.useFakeTimers()
    const mic = fakeMic()
    const promise = connectLiveVoice({
      microphone: mic.stream,
      negotiate: async () => NEGOTIATION,
      startTimeoutMs: 1_000,
    })
    const assertion = expect(promise).rejects.toThrow('conexión de voz a tiempo')
    await vi.advanceTimersByTimeAsync(1_001)
    await assertion
    expect(mic.track.stop).toHaveBeenCalled()
    expect(FakePeer.instances[0].close).toHaveBeenCalled()
  })

  it('requestKioskMicrophone pide cancelación de eco, supresión de ruido y AGC', async () => {
    const getUserMedia = vi.fn(async () => ({}) as MediaStream)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    await requestKioskMicrophone()
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
  })
})
