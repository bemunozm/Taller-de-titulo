import type { DirectCallEndCause, DirectCallSignalingKind, DirectCallVisitorEvent } from '@/helpers/directCall'
import {
  connectDirectCallMedia,
  DirectCallMediaError,
  SILENT_ACTIVITY,
  type DirectCallAudioActivity,
  type DirectCallMedia,
  type DirectCallMediaOptions,
} from '@/services/directCallTransport'

/**
 * The visitor's side of a direct call with a resident (docs/modulos/kiosco-voz-gpt-live.md §17), without React:
 * the fixed kiosk and the visitor's phone use it the same way. It starts when the backend sends
 * `direct_call ringing`, publishes the microphone the voice already had (no new permission) and listens to the
 * resident. The backend owns the phases (`connected`, `ended`); here they are only followed and shown.
 */

/** Past the backend's windows, without its event, the call is closed locally (lost socket). */
export const VISITOR_DIRECT_CALL_EVENT_MARGIN_MS = 10_000
/** A media failure (MediaMTX/network) is retried once, this long after, while still ringing. */
export const VISITOR_DIRECT_CALL_RETRY_MS = 2_000

export type VisitorDirectCallPhase = 'ringing' | 'connected' | 'ended'

export interface VisitorDirectCallState {
  phase: VisitorDirectCallPhase
  callId: string
  /** Local clock when the backend said `connected`; `null` before. */
  connectedAt: number | null
  maxDurationMs: number
  activity: DirectCallAudioActivity
  /** With `ended`: why. */
  cause: DirectCallEndCause | null
  /** With `ended`: the request still waits for the resident's decision. */
  requestPending: boolean
  /** The audio could not be set up from this device (still waiting for the backend's verdict). */
  mediaProblem: boolean
  /** The browser blocked playback: a tap is needed. */
  playbackBlocked: boolean
  /**
   * The kiosk has entrance cameras the resident may watch (`entranceCamerasVisible` of the backend): while the call
   * lives the screen tells the visitor. Never which cameras.
   */
  entranceCamerasVisible: boolean
}

export interface VisitorDirectCallApi {
  signal: (kind: DirectCallSignalingKind, callId: string, offer: string) => Promise<string>
  /** Hangs up ONLY the conversation with the resident (the session goes on). */
  end: () => Promise<void>
}

export interface VisitorDirectCallDeps {
  api: VisitorDirectCallApi
  microphone: MediaStream
  audio: HTMLAudioElement
  onChange: (state: VisitorDirectCallState) => void
  connectMedia?: (options: DirectCallMediaOptions) => Promise<DirectCallMedia>
  now?: () => number
}

type RingingEvent = Extract<DirectCallVisitorEvent, { phase: 'ringing' }>

export class VisitorDirectCall {
  private state: VisitorDirectCallState
  private readonly deps: VisitorDirectCallDeps
  private readonly now: () => number
  private readonly connectTimeoutMs: number
  private media: DirectCallMedia | null = null
  private abort: AbortController | null = null
  private retried = false
  private disposed = false
  private safetyTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(ringing: RingingEvent, deps: VisitorDirectCallDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.connectTimeoutMs = ringing.connectTimeoutMs
    this.state = {
      phase: 'ringing',
      callId: ringing.callId,
      connectedAt: null,
      maxDurationMs: ringing.maxDurationMs,
      activity: SILENT_ACTIVITY,
      cause: null,
      requestPending: true,
      mediaProblem: false,
      playbackBlocked: false,
      entranceCamerasVisible: ringing.entranceCamerasVisible,
    }
  }

  get callId(): string {
    return this.state.callId
  }

  getState(): VisitorDirectCallState {
    return this.state
  }

  /** The call is ringing or connected (what "Colgar" ends). */
  isLive(): boolean {
    return this.state.phase === 'ringing' || this.state.phase === 'connected'
  }

  /** Starts WHIP + WHEP. Sofía may still be saying her last phrase: she keeps sounding on her own element. */
  start(): void {
    this.armSafety(this.connectTimeoutMs + VISITOR_DIRECT_CALL_EVENT_MARGIN_MS, 'connect_timeout')
    void this.connect()
  }

  /** `connected` / `ended` of THIS call (other call ids are ignored). */
  handle(event: DirectCallVisitorEvent): void {
    if (this.disposed || event.callId !== this.state.callId) return
    if (event.phase === 'connected') {
      if (this.state.phase !== 'ringing') return
      this.set({
        phase: 'connected',
        connectedAt: this.now(),
        maxDurationMs: event.maxDurationMs,
        mediaProblem: false,
        // Never hide a notice already shown during the same call.
        entranceCamerasVisible: this.state.entranceCamerasVisible || event.entranceCamerasVisible,
      })
      this.armSafety(event.maxDurationMs + VISITOR_DIRECT_CALL_EVENT_MARGIN_MS, 'max_duration')
      return
    }
    if (event.phase === 'ended') {
      this.end(event.cause, event.requestPending)
    }
  }

  /** "Colgar": ends the conversation (the backend answers with `ended visitor_hangup`). Best effort. */
  hangUp(): void {
    if (!this.isLive()) return
    void this.deps.api.end().catch(() => undefined)
    this.end('visitor_hangup', true)
  }

  /** Retries playback after the browser blocked it. */
  resumePlayback(): void {
    const media = this.media
    if (!media) return
    void media.resumePlayback().then((playing) => {
      if (playing) this.set({ playbackBlocked: false })
    })
  }

  /** Releases the media without telling the backend (the owner already ends the whole session). */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.release()
  }

  // ---------------------------------------------------------------- internals

  private async connect(): Promise<void> {
    const microphone = this.deps.microphone
    const track = (typeof microphone.getAudioTracks === 'function' ? microphone.getAudioTracks() : microphone.getTracks())[0]
    if (!track) {
      this.set({ mediaProblem: true })
      return
    }
    const abort = new AbortController()
    this.abort = abort
    const callId = this.state.callId
    const connect = this.deps.connectMedia ?? connectDirectCallMedia
    try {
      const media = await connect({
        microphoneTrack: track,
        audio: this.deps.audio,
        signal: abort.signal,
        connectTimeoutMs: this.connectTimeoutMs,
        signaling: {
          publish: (offer) => this.deps.api.signal('whip', callId, offer),
          listen: (offer) => this.deps.api.signal('whep', callId, offer),
        },
        onActivity: (activity) => {
          if (!this.disposed) this.set({ activity })
        },
        onConnectionStateChange: (connectionState) => {
          // The relay dropped mid-call: hang up so the resident is not left talking alone.
          if (connectionState === 'failed' && this.state.phase === 'connected') this.hangUp()
        },
        onPlaybackBlocked: () => {
          if (!this.disposed) this.set({ playbackBlocked: true })
        },
      })
      if (this.disposed || !this.isLive() || abort.signal.aborted) {
        media.close()
        return
      }
      this.media = media
    } catch (error) {
      if (this.disposed || !this.isLive() || abort.signal.aborted) return
      const kind = error instanceof DirectCallMediaError ? error.kind : 'failed'
      // `ended`: the backend already closed it (its event says why). The rest: retry once, then wait for its verdict.
      if (kind === 'ended' || kind === 'aborted') return
      if (!this.retried && this.state.phase === 'ringing') {
        this.retried = true
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null
          if (!this.disposed && this.isLive()) void this.connect()
        }, VISITOR_DIRECT_CALL_RETRY_MS)
        return
      }
      this.set({ mediaProblem: true })
    } finally {
      if (this.abort === abort) this.abort = null
    }
  }

  private end(cause: DirectCallEndCause, requestPending: boolean): void {
    if (this.state.phase === 'ended') {
      // Our own hang-up was optimistic: the backend's event has the final word on the request.
      if (this.state.cause !== cause || this.state.requestPending !== requestPending) this.set({ cause, requestPending })
      return
    }
    this.release()
    this.set({ phase: 'ended', cause, requestPending, activity: SILENT_ACTIVITY, playbackBlocked: false })
  }

  /** Without the backend's event in time (lost socket), the call is closed locally; the request stays pending. */
  private armSafety(delayMs: number, cause: DirectCallEndCause): void {
    if (this.safetyTimer !== null) clearTimeout(this.safetyTimer)
    this.safetyTimer = setTimeout(() => {
      this.safetyTimer = null
      if (this.disposed || !this.isLive()) return
      if (cause === 'max_duration') {
        this.hangUp()
        return
      }
      this.end(cause, true)
    }, delayMs)
  }

  private release(): void {
    if (this.safetyTimer !== null) {
      clearTimeout(this.safetyTimer)
      this.safetyTimer = null
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.abort?.abort()
    this.abort = null
    const media = this.media
    this.media = null
    try {
      media?.close()
    } catch {
      // Already closed.
    }
  }

  private set(patch: Partial<VisitorDirectCallState>): void {
    this.state = { ...this.state, ...patch }
    this.deps.onChange(this.state)
  }
}
