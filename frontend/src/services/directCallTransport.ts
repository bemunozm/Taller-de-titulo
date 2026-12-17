import { isAxiosError } from 'axios'
import { DIRECT_CALL_CONNECT_TIMEOUT_MS, DIRECT_CALL_PEER_NOT_READY } from '@/helpers/directCall'
import { ApiError } from '@/helpers/httpErrors'

/**
 * Media of a direct visitor-resident call (docs/modulos/kiosco-voz-gpt-live.md §17). The central MediaMTX relays
 * the audio: each side PUBLISHES its microphone (WHIP) and LISTENS to the other side (WHEP), two peers per side.
 * The backend proxies the signaling; there is no trickle, so the offer goes out with every ICE candidate.
 *
 * Shared by the resident app, the fixed kiosk and the visitor's phone. Knows nothing about HTTP: `signaling`
 * sends the offers and returns the answers.
 */

/** Wait for the ICE gathering before sending the offer (the spike measured well under this). */
export const DIRECT_CALL_ICE_GATHERING_TIMEOUT_MS = 3_000
/**
 * WHEP `409 peer_not_ready`: the other side (or this one) has not published yet; retried every this. 1.5 s keeps the
 * retries well under the route's rate limit for the whole 30 s window.
 */
export const DIRECT_CALL_PEER_RETRY_MS = 1_500
/** How often `getStats` is read to know if audio arrives and who is talking. */
export const DIRECT_CALL_STATS_INTERVAL_MS = 400
/** No new audio bytes for this long: the other side is considered silent/disconnected ("no se oye"). */
export const DIRECT_CALL_AUDIO_STALE_MS = 2_000
/** Level (0..1) above which a side counts as "talking". */
export const DIRECT_CALL_SPEAKING_LEVEL = 0.02

export interface DirectCallSignaling {
  /** WHIP: publishes the own microphone. Returns the SDP answer. */
  publish: (offer: string) => Promise<string>
  /** WHEP: listens to the other side. Returns the SDP answer. */
  listen: (offer: string) => Promise<string>
}

/**
 * - `aborted`: the caller cancelled (hang up, unmount).
 * - `timeout`: the other side never published within the connect window.
 * - `ended`: the backend says the call is over (404/409 other than `peer_not_ready`).
 * - `failed`: anything else (MediaMTX rejected it, network, WebRTC).
 */
export type DirectCallMediaErrorKind = 'aborted' | 'timeout' | 'ended' | 'failed'

export class DirectCallMediaError extends Error {
  readonly kind: DirectCallMediaErrorKind

  constructor(kind: DirectCallMediaErrorKind, message = `direct call media ${kind}`) {
    super(message)
    this.name = 'DirectCallMediaError'
    this.kind = kind
  }
}

/** What the UI shows about the audio. */
export interface DirectCallAudioActivity {
  /** Audio packets from the other side keep arriving. */
  remoteFlowing: boolean
  /** The other side is talking now. */
  remoteSpeaking: boolean
  /** This side's microphone picks up voice now. */
  localSpeaking: boolean
}

export const SILENT_ACTIVITY: DirectCallAudioActivity = { remoteFlowing: false, remoteSpeaking: false, localSpeaking: false }

export interface DirectCallMediaOptions {
  /** The SAME microphone track the voice used (no new permission prompt). Never stopped here. */
  microphoneTrack: MediaStreamTrack
  signaling: DirectCallSignaling
  /** Where the other side plays; activated in a user gesture beforehand (iOS). */
  audio: HTMLAudioElement
  connectTimeoutMs?: number
  retryDelayMs?: number
  iceGatheringTimeoutMs?: number
  statsIntervalMs?: number
  signal?: AbortSignal
  /** Changes of the audio activity (only on change). */
  onActivity?: (activity: DirectCallAudioActivity) => void
  /** Combined state of both peers: `failed` if any failed, `connected` when both are. */
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void
  /** The browser refused to play without a gesture: show a "tap to hear" button (`resumePlayback`). */
  onPlaybackBlocked?: () => void
  /** For tests. */
  createPeer?: () => RTCPeerConnection
  now?: () => number
}

export interface DirectCallMedia {
  /** Idempotent: closes both peers and stops playback. The microphone stays with its owner. */
  close: () => void
  /** Retries playback after a blocked autoplay; `true` if it plays now. */
  resumePlayback: () => Promise<boolean>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function statusOf(error: unknown): number | null {
  if (error instanceof ApiError) return error.status
  if (isAxiosError(error)) return error.response?.status ?? null
  return null
}

/** WHEP answered `409 { code: 'peer_not_ready' }`. */
export function isPeerNotReadyError(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 409 && error.code === DIRECT_CALL_PEER_NOT_READY
  if (isAxiosError(error)) {
    const data: unknown = error.response?.data
    return error.response?.status === 409 && isRecord(data) && data.code === DIRECT_CALL_PEER_NOT_READY
  }
  return false
}

function classifySignalingError(error: unknown): DirectCallMediaError {
  if (error instanceof DirectCallMediaError) return error
  const status = statusOf(error)
  if (status === 404 || status === 409) return new DirectCallMediaError('ended')
  return new DirectCallMediaError('failed')
}

/** Resolves when ICE gathering is complete or after `timeoutMs` (whatever was gathered goes out). */
function iceGatheringComplete(peer: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      peer.removeEventListener('icegatheringstatechange', onChange)
      resolve()
    }
    const onChange = () => {
      if (peer.iceGatheringState === 'complete') done()
    }
    const timer = setTimeout(done, timeoutMs)
    peer.addEventListener('icegatheringstatechange', onChange)
  })
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DirectCallMediaError('aborted'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DirectCallMediaError('aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function combineStates(a: RTCPeerConnectionState, b: RTCPeerConnectionState): RTCPeerConnectionState {
  const states = [a, b]
  if (states.includes('failed')) return 'failed'
  if (states.includes('closed')) return 'closed'
  if (states.includes('disconnected')) return 'disconnected'
  if (states.every((state) => state === 'connected')) return 'connected'
  if (states.includes('connecting') || states.includes('connected')) return 'connecting'
  return 'new'
}

interface InboundSample {
  bytes: number
  energy: number | null
  duration: number | null
  level: number | null
}

/** Inbound audio of the listening peer (`inbound-rtp`, kind audio). */
function readInbound(report: RTCStatsReport): InboundSample | null {
  let sample: InboundSample | null = null
  report.forEach((stat: unknown) => {
    if (!isRecord(stat) || stat.type !== 'inbound-rtp' || (stat.kind !== 'audio' && stat.mediaType !== 'audio')) return
    sample = {
      bytes: typeof stat.bytesReceived === 'number' ? stat.bytesReceived : 0,
      energy: typeof stat.totalAudioEnergy === 'number' ? stat.totalAudioEnergy : null,
      duration: typeof stat.totalSamplesDuration === 'number' ? stat.totalSamplesDuration : null,
      level: typeof stat.audioLevel === 'number' ? stat.audioLevel : null,
    }
  })
  return sample
}

/** Microphone level of the publishing peer (`media-source`, kind audio); `null` if the browser does not report it. */
function readLocalLevel(report: RTCStatsReport): number | null {
  let level: number | null = null
  report.forEach((stat: unknown) => {
    if (isRecord(stat) && stat.type === 'media-source' && stat.kind === 'audio' && typeof stat.audioLevel === 'number') {
      level = stat.audioLevel
    }
  })
  return level
}

/**
 * Connects both peers. Resolves once WHIP and WHEP have their answers (the backend reports `connected` by event);
 * rejects with `DirectCallMediaError` and releases everything on failure.
 */
export async function connectDirectCallMedia(options: DirectCallMediaOptions): Promise<DirectCallMedia> {
  const {
    microphoneTrack,
    signaling,
    audio,
    connectTimeoutMs = DIRECT_CALL_CONNECT_TIMEOUT_MS,
    retryDelayMs = DIRECT_CALL_PEER_RETRY_MS,
    iceGatheringTimeoutMs = DIRECT_CALL_ICE_GATHERING_TIMEOUT_MS,
    statsIntervalMs = DIRECT_CALL_STATS_INTERVAL_MS,
  } = options
  const now = options.now ?? (() => Date.now())
  const createPeer = options.createPeer ?? (() => new RTCPeerConnection())
  const deadline = now() + connectTimeoutMs

  // Own controller: the caller's signal and a local failure both stop the retries.
  const abort = new AbortController()
  const onCallerAbort = () => abort.abort()
  if (options.signal?.aborted) throw new DirectCallMediaError('aborted')
  options.signal?.addEventListener('abort', onCallerAbort, { once: true })

  const publisher = createPeer()
  const listener = createPeer()
  let closed = false
  let statsTimer: ReturnType<typeof setInterval> | null = null
  let lastState: RTCPeerConnectionState = 'new'
  let activity: DirectCallAudioActivity = SILENT_ACTIVITY

  const close = () => {
    if (closed) return
    closed = true
    abort.abort()
    options.signal?.removeEventListener('abort', onCallerAbort)
    if (statsTimer !== null) {
      clearInterval(statsTimer)
      statsTimer = null
    }
    for (const peer of [publisher, listener]) {
      peer.onconnectionstatechange = null
      peer.ontrack = null
      try {
        peer.close()
      } catch {
        // Already closed.
      }
    }
    audio.pause()
    audio.srcObject = null
  }

  const play = async (): Promise<boolean> => {
    try {
      await audio.play()
      return true
    } catch (error: unknown) {
      // Only the autoplay policy; an `AbortError` (another load interrupted it) is not a block.
      if (!closed && isRecord(error) && error.name === 'NotAllowedError') options.onPlaybackBlocked?.()
      return false
    }
  }

  const reportState = () => {
    if (closed) return
    const state = combineStates(publisher.connectionState, listener.connectionState)
    if (state === lastState) return
    lastState = state
    options.onConnectionStateChange?.(state)
  }
  publisher.onconnectionstatechange = reportState
  listener.onconnectionstatechange = reportState

  listener.ontrack = (event: RTCTrackEvent) => {
    audio.srcObject = event.streams[0] ?? new MediaStream([event.track])
    void play()
  }

  const negotiate = async (peer: RTCPeerConnection): Promise<string> => {
    const offer = await peer.createOffer()
    await peer.setLocalDescription(offer)
    await iceGatheringComplete(peer, iceGatheringTimeoutMs)
    const sdp = peer.localDescription?.sdp ?? offer.sdp
    if (!sdp) throw new DirectCallMediaError('failed', 'empty offer')
    return sdp
  }

  const publish = async () => {
    const offer = await negotiate(publisher)
    let answer: string
    try {
      answer = await signaling.publish(offer)
    } catch (error) {
      throw classifySignalingError(error)
    }
    if (closed) throw new DirectCallMediaError('aborted')
    await publisher.setRemoteDescription({ type: 'answer', sdp: answer })
  }

  const listen = async () => {
    // The same offer is resent on each retry: a 409 created nothing on the server.
    const offer = await negotiate(listener)
    for (;;) {
      if (abort.signal.aborted) throw new DirectCallMediaError('aborted')
      try {
        const answer = await signaling.listen(offer)
        if (closed) throw new DirectCallMediaError('aborted')
        await listener.setRemoteDescription({ type: 'answer', sdp: answer })
        return
      } catch (error) {
        if (!isPeerNotReadyError(error)) throw classifySignalingError(error)
        if (now() + retryDelayMs > deadline) throw new DirectCallMediaError('timeout')
        await sleep(retryDelayMs, abort.signal)
      }
    }
  }

  try {
    publisher.addTransceiver(microphoneTrack, { direction: 'sendonly' })
    listener.addTransceiver('audio', { direction: 'recvonly' })
    // If one side fails the other stops retrying (and its result is irrelevant).
    const tasks = [publish(), listen()].map((task) =>
      task.catch((error: unknown) => {
        abort.abort()
        throw error
      }),
    )
    const results = await Promise.allSettled(tasks)
    if (closed || options.signal?.aborted) throw new DirectCallMediaError('aborted')
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result): unknown => result.reason)
    if (failures.length > 0) {
      // The real failure wins over the `aborted` it caused on the other side.
      const real = failures.find((error) => !(error instanceof DirectCallMediaError && error.kind === 'aborted')) ?? failures[0]
      throw real instanceof DirectCallMediaError ? real : new DirectCallMediaError('failed')
    }
  } catch (error) {
    close()
    if (error instanceof DirectCallMediaError) throw error
    throw new DirectCallMediaError('failed')
  }

  if (options.onActivity) {
    const onActivity = options.onActivity
    let previous: InboundSample | null = null
    let lastGrowthAt: number | null = null
    let reading = false
    statsTimer = setInterval(() => {
      if (closed || reading) return
      reading = true
      void Promise.all([listener.getStats(), publisher.getStats().catch(() => null)])
        .then(([inboundReport, outboundReport]) => {
          if (closed) return
          const sample = readInbound(inboundReport)
          const at = now()
          let level = sample?.level ?? null
          if (sample && previous) {
            if (sample.bytes > previous.bytes) lastGrowthAt = at
            if (level === null && sample.energy !== null && previous.energy !== null && sample.duration !== null && previous.duration !== null) {
              const elapsed = sample.duration - previous.duration
              level = elapsed > 0 ? Math.sqrt(Math.max(0, sample.energy - previous.energy) / elapsed) : null
            }
          }
          previous = sample
          const remoteFlowing = lastGrowthAt !== null && at - lastGrowthAt <= DIRECT_CALL_AUDIO_STALE_MS
          const localLevel = outboundReport ? readLocalLevel(outboundReport) : null
          const next: DirectCallAudioActivity = {
            remoteFlowing,
            remoteSpeaking: remoteFlowing && level !== null && level >= DIRECT_CALL_SPEAKING_LEVEL,
            localSpeaking: localLevel !== null && localLevel >= DIRECT_CALL_SPEAKING_LEVEL,
          }
          if (
            next.remoteFlowing !== activity.remoteFlowing ||
            next.remoteSpeaking !== activity.remoteSpeaking ||
            next.localSpeaking !== activity.localSpeaking
          ) {
            activity = next
            onActivity(next)
          }
        })
        .catch(() => undefined)
        .finally(() => {
          reading = false
        })
    }, statsIntervalMs)
  }

  return { close, resumePlayback: play }
}

/** Kind of microphone failure, for the UI. */
export type MicrophoneProblem = 'mic-denied' | 'mic-missing' | 'mic-busy'

export function classifyMicrophoneError(error: unknown): MicrophoneProblem {
  const name = isRecord(error) && typeof error.name === 'string' ? error.name : ''
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'mic-missing'
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'mic-busy'
  return 'mic-denied'
}

/**
 * Activates an `<audio>` inside a user gesture: iOS Safari only lets an element play later without another
 * gesture if the user already activated it. There is nothing to play yet.
 */
export function primeAudioElement(audio: HTMLAudioElement | null): void {
  if (!audio) return
  try {
    const playing: Promise<void> | undefined = audio.play()
    playing?.catch(() => undefined)
  } catch {
    // No support: playback is retried when the track arrives.
  }
}
