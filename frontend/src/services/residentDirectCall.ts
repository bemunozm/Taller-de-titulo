import { useSyncExternalStore } from 'react'
import { ConciergeAPI } from '@/api/ConciergeAPI'
import {
  DIRECT_CALL_ERROR_CODES,
  type DirectCallEndCause,
  type DirectCallEntranceCamera,
  type DirectCallResidentEvent,
  type DirectCallSignalingKind,
  type DirectCallStartResponse,
} from '@/helpers/directCall'
import type { ResidentCallProblem } from '@/helpers/directCallMessages'
import { ApiError } from '@/helpers/httpErrors'
import {
  classifyMicrophoneError,
  connectDirectCallMedia,
  DirectCallMediaError,
  primeAudioElement,
  SILENT_ACTIVITY,
  type DirectCallAudioActivity,
  type DirectCallMedia,
  type DirectCallMediaOptions,
} from '@/services/directCallTransport'

/**
 * The resident's side of a direct call with a visitor (docs/modulos/kiosco-voz-gpt-live.md §17). One call at a
 * time per app, so it lives in a module store (not in a card): the arrival card, the notification card and the
 * pop-up show the same call, and closing a card does not drop it. React reads it with `useResidentDirectCall`.
 */

/** Past the backend's windows, without its event, the call is closed locally (lost socket). */
export const RESIDENT_DIRECT_CALL_EVENT_MARGIN_MS = 10_000

/**
 * - `starting`: asking for the microphone and taking the call.
 * - `ringing`: taken; the audio is connecting.
 * - `connected`: both sides publish.
 * - `ended`: the conversation is over (`cause`); the request may still wait for the decision.
 * - `failed`: it never started (`problem`).
 */
export type ResidentCallPhase = 'idle' | 'starting' | 'ringing' | 'connected' | 'ended' | 'failed'

export interface ResidentCallState {
  phase: ResidentCallPhase
  sessionId: string | null
  callId: string | null
  connectedAt: number | null
  maxDurationMs: number
  activity: DirectCallAudioActivity
  cause: DirectCallEndCause | null
  /** With `ended` without decision: how long the request still waits (backend's `pendingDecisionMs`). */
  pendingDecisionMs: number | null
  problem: ResidentCallProblem | null
  playbackBlocked: boolean
  /** Cameras of the visitor's entrance the resident can watch while the call lives (empty: no video). */
  entranceCameras: DirectCallEntranceCamera[]
}

export const IDLE_RESIDENT_CALL: ResidentCallState = {
  phase: 'idle',
  sessionId: null,
  callId: null,
  connectedAt: null,
  maxDurationMs: 0,
  activity: SILENT_ACTIVITY,
  cause: null,
  pendingDecisionMs: null,
  problem: null,
  playbackBlocked: false,
  entranceCameras: [],
}

export interface ResidentDirectCallApi {
  start: (sessionId: string) => Promise<DirectCallStartResponse>
  signal: (sessionId: string, kind: DirectCallSignalingKind, callId: string, offer: string) => Promise<string>
  end: (sessionId: string) => Promise<unknown>
}

export interface ResidentDirectCallDeps {
  api: ResidentDirectCallApi
  requestMicrophone: () => Promise<MediaStream>
  connectMedia: (options: DirectCallMediaOptions) => Promise<DirectCallMedia>
  isSupported: () => boolean
  now: () => number
}

function defaultMicrophone(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
}

function defaultSupport(): boolean {
  return (
    typeof RTCPeerConnection === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  )
}

const DEFAULT_DEPS: ResidentDirectCallDeps = {
  api: {
    start: (sessionId) => ConciergeAPI.startDirectCall(sessionId),
    signal: (sessionId, kind, callId, offer) => ConciergeAPI.signalDirectCall(sessionId, kind, callId, offer),
    end: (sessionId) => ConciergeAPI.endDirectCall(sessionId),
  },
  requestMicrophone: defaultMicrophone,
  connectMedia: connectDirectCallMedia,
  isSupported: defaultSupport,
  now: () => Date.now(),
}

/**
 * The 409 of "Hablar" (contract §17): by its stable `code`; the backend's message is read only as a fallback (an
 * older backend without `code`). `talkedBefore`: this app already had THIS session's call, so `direct_call_taken`
 * means "you already talked", never "another resident". Anything unknown counts as "the request no longer waits".
 */
export function classifyStartConflict(code: string | null, message: string, talkedBefore = false): ResidentCallProblem {
  switch (code) {
    case DIRECT_CALL_ERROR_CODES.DIRECT_CALL_TAKEN:
      return talkedBefore || /ya hablaste/i.test(message) ? 'already-talked' : 'taken'
    case DIRECT_CALL_ERROR_CODES.VISITOR_GONE:
      return 'visitor-gone'
    case DIRECT_CALL_ERROR_CODES.REQUEST_NOT_WAITING:
      return 'not-waiting'
    default:
      break
  }
  if (/ya hablaste/i.test(message)) return 'already-talked'
  if (/otro residente/i.test(message)) return talkedBefore ? 'already-talked' : 'taken'
  if (/visita ya no est/i.test(message)) return 'visitor-gone'
  return 'not-waiting'
}

function classifyStartError(error: unknown, talkedBefore: boolean): ResidentCallProblem {
  if (!(error instanceof ApiError)) return 'failed'
  if (error.networkFailure) return 'network'
  switch (error.status) {
    case 409:
      return classifyStartConflict(error.code, error.message, talkedBefore)
    case 403:
    case 401:
      return 'forbidden'
    case 404:
      return 'not-waiting'
    case 429:
      return 'rate-limited'
    default:
      return 'failed'
  }
}

export class ResidentDirectCallStore {
  private state: ResidentCallState = IDLE_RESIDENT_CALL
  private readonly listeners = new Set<() => void>()
  private deps: ResidentDirectCallDeps
  private audio: HTMLAudioElement | null = null
  private microphone: MediaStream | null = null
  private media: DirectCallMedia | null = null
  private abort: AbortController | null = null
  private attempt = 0
  private safetyTimer: ReturnType<typeof setTimeout> | null = null

  constructor(deps: ResidentDirectCallDeps = DEFAULT_DEPS) {
    this.deps = deps
  }

  getState = (): ResidentCallState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The page's `<audio playsInline>` (one for the whole app). */
  attachAudio(audio: HTMLAudioElement | null): void {
    this.audio = audio
  }

  /** There is a call being set up or in progress (only one at a time). */
  isLive(): boolean {
    return this.state.phase === 'starting' || this.state.phase === 'ringing' || this.state.phase === 'connected'
  }

  /**
   * "Hablar". MUST run inside the user's tap: it activates the audio element (iOS) and asks for the microphone
   * before taking the call, so a denied microphone does not take the call away from another resident.
   */
  async start(sessionId: string): Promise<void> {
    if (this.isLive()) return
    if (!this.deps.isSupported()) {
      this.set({ ...IDLE_RESIDENT_CALL, phase: 'failed', sessionId, problem: 'unsupported' })
      return
    }
    primeAudioElement(this.audio)
    // This app already took THIS session's call (ended now): a second "Hablar" is refused as "you already talked".
    const talkedBefore = this.state.sessionId === sessionId && this.state.callId !== null
    const attempt = ++this.attempt
    const isCurrent = () => this.attempt === attempt
    this.set({ ...IDLE_RESIDENT_CALL, phase: 'starting', sessionId })

    let microphone: MediaStream
    try {
      microphone = await this.deps.requestMicrophone()
    } catch (error) {
      if (isCurrent()) this.set({ phase: 'failed', problem: classifyMicrophoneError(error) })
      return
    }
    if (!isCurrent()) {
      stopTracks(microphone)
      return
    }
    this.microphone = microphone

    let started: DirectCallStartResponse
    try {
      started = await this.deps.api.start(sessionId)
    } catch (error) {
      if (!isCurrent()) return
      this.releaseMicrophone()
      this.set({ phase: 'failed', problem: classifyStartError(error, talkedBefore) })
      return
    }
    if (!isCurrent()) {
      // Hung up while the call was being taken: the visitor must not wait for nobody.
      void this.deps.api.end(sessionId).catch(() => undefined)
      return
    }
    this.set({
      phase: 'ringing',
      callId: started.callId,
      maxDurationMs: started.maxDurationMs,
      entranceCameras: started.entranceCameras,
    })
    this.armSafety(started.connectTimeoutMs + RESIDENT_DIRECT_CALL_EVENT_MARGIN_MS, attempt)
    await this.connect(sessionId, started, attempt)
  }

  /** "Colgar": ends the conversation; the request stays pending (the backend confirms with `ended`). */
  hangUp(): void {
    const { phase, sessionId } = this.state
    if (!this.isLive() || sessionId === null) return
    this.attempt += 1
    this.release()
    if (phase !== 'starting') void this.deps.api.end(sessionId).catch(() => undefined)
    this.set({ phase: phase === 'starting' ? 'idle' : 'ended', cause: phase === 'starting' ? null : 'resident_hangup', activity: SILENT_ACTIVITY })
  }

  /**
   * The resident decided inside the call (`/respond` succeeded): the backend ends the call by itself (`decided`);
   * the local media closes right away so nothing keeps sounding.
   */
  afterDecision(sessionId: string): void {
    if (this.state.sessionId !== sessionId) return
    if (this.isLive()) {
      this.attempt += 1
      this.release()
    }
    this.set({ ...IDLE_RESIDENT_CALL })
  }

  /** `concierge:direct_call` of the socket. Only the call this app took moves the state. */
  handleEvent(event: DirectCallResidentEvent): void {
    const { sessionId, callId, phase } = this.state
    if (event.sessionId !== sessionId || !event.answeredByYou || (callId !== null && event.callId !== callId)) return
    if (event.phase === 'connected' && phase === 'ringing') {
      this.set({ phase: 'connected', connectedAt: this.deps.now() })
      this.armSafety(this.state.maxDurationMs + RESIDENT_DIRECT_CALL_EVENT_MARGIN_MS, this.attempt, true)
      return
    }
    if (event.phase === 'ended') {
      if (phase === 'ended') {
        // The optimistic local end is corrected by the backend's cause.
        if (event.cause && event.cause !== this.state.cause) this.set({ cause: event.cause })
        if (event.pendingDecisionMs !== undefined) this.set({ pendingDecisionMs: event.pendingDecisionMs })
        return
      }
      if (!this.isLive()) return
      this.attempt += 1
      this.release()
      this.set({
        phase: 'ended',
        cause: event.cause ?? null,
        pendingDecisionMs: event.pendingDecisionMs ?? null,
        activity: SILENT_ACTIVITY,
        playbackBlocked: false,
      })
    }
  }

  /** Forgets an ended/failed call of this session (its notice is dismissed). */
  dismiss(sessionId: string): void {
    if (this.state.sessionId !== sessionId || this.isLive()) return
    this.set({ ...IDLE_RESIDENT_CALL })
  }

  resumePlayback(): void {
    const media = this.media
    if (!media) return
    void media.resumePlayback().then((playing) => {
      if (playing) this.set({ playbackBlocked: false })
    })
  }

  /** For tests and logout: drops everything. */
  reset(deps?: ResidentDirectCallDeps): void {
    this.attempt += 1
    this.release()
    if (deps) this.deps = deps
    this.state = IDLE_RESIDENT_CALL
    this.listeners.forEach((listener) => listener())
  }

  // ---------------------------------------------------------------- internals

  private async connect(sessionId: string, started: DirectCallStartResponse, attempt: number): Promise<void> {
    const microphone = this.microphone
    const tracks = microphone === null ? [] : typeof microphone.getAudioTracks === 'function' ? microphone.getAudioTracks() : microphone.getTracks()
    const track = tracks[0]
    const audio = this.audio ?? (typeof Audio === 'function' ? new Audio() : null)
    if (!track || !audio) {
      this.failConnection(sessionId)
      return
    }
    const abort = new AbortController()
    this.abort = abort
    const isCurrent = () => this.attempt === attempt && !abort.signal.aborted
    try {
      const media = await this.deps.connectMedia({
        microphoneTrack: track,
        audio,
        signal: abort.signal,
        connectTimeoutMs: started.connectTimeoutMs,
        signaling: {
          publish: (offer) => this.deps.api.signal(sessionId, 'whip', started.callId, offer),
          listen: (offer) => this.deps.api.signal(sessionId, 'whep', started.callId, offer),
        },
        onActivity: (activity) => {
          if (isCurrent()) this.set({ activity })
        },
        onConnectionStateChange: (connectionState) => {
          if (isCurrent() && connectionState === 'failed') this.failConnection(sessionId)
        },
        onPlaybackBlocked: () => {
          if (isCurrent()) this.set({ playbackBlocked: true })
        },
      })
      if (!isCurrent()) {
        media.close()
        return
      }
      this.media = media
    } catch (error) {
      if (!isCurrent()) return
      // `ended`: the backend already closed it and its event says why.
      if (error instanceof DirectCallMediaError && (error.kind === 'ended' || error.kind === 'aborted')) return
      this.failConnection(sessionId)
    } finally {
      if (this.abort === abort) this.abort = null
    }
  }

  /** The audio could not connect (network blocking UDP, MediaMTX): hang up so the visitor is not left waiting. */
  private failConnection(sessionId: string): void {
    this.attempt += 1
    this.release()
    void this.deps.api.end(sessionId).catch(() => undefined)
    this.set({ phase: 'ended', cause: null, problem: 'connect-failed', activity: SILENT_ACTIVITY })
  }

  private armSafety(delayMs: number, attempt: number, hangUp = false): void {
    if (this.safetyTimer !== null) clearTimeout(this.safetyTimer)
    this.safetyTimer = setTimeout(() => {
      this.safetyTimer = null
      if (this.attempt !== attempt || !this.isLive()) return
      if (hangUp) {
        this.hangUp()
        this.set({ cause: 'max_duration' })
        return
      }
      const sessionId = this.state.sessionId
      if (sessionId !== null) this.failConnection(sessionId)
    }, delayMs)
  }

  private release(): void {
    if (this.safetyTimer !== null) {
      clearTimeout(this.safetyTimer)
      this.safetyTimer = null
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
    this.releaseMicrophone()
  }

  private releaseMicrophone(): void {
    const microphone = this.microphone
    this.microphone = null
    if (microphone) stopTracks(microphone)
  }

  private set(patch: Partial<ResidentCallState>): void {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }
}

function stopTracks(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop())
}

/** The single store of the app. */
export const residentDirectCall = new ResidentDirectCallStore()

const getIdle = () => IDLE_RESIDENT_CALL

/** The direct call of `sessionId`, or `null` if the app's call (if any) is another one. */
export function useResidentDirectCall(sessionId: string): ResidentCallState | null {
  const state = useSyncExternalStore(residentDirectCall.subscribe, residentDirectCall.getState, getIdle)
  return state.sessionId === sessionId && state.phase !== 'idle' ? state : null
}

/** Whether ANY direct call is being set up or in progress (only one at a time). */
export function useIsAnyDirectCallLive(): boolean {
  const state = useSyncExternalStore(residentDirectCall.subscribe, residentDirectCall.getState, getIdle)
  return state.phase === 'starting' || state.phase === 'ringing' || state.phase === 'connected'
}
