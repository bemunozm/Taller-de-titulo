import { ApiError } from '@/helpers/httpErrors'
import { CONCIERGE_VOICE_EVENT, parseConciergeVoiceEvent, type ConciergeVoiceEvent, type ToolExecutionResponse, type VoiceCallEndReason } from '@/helpers/conciergeVoiceEvent'
import {
  interpretKioskSessionStatus,
  interpretResidentResponsePayload,
  readResidentResponseAccess,
  type ResidentOutcome,
} from '@/helpers/kioskResidentResponse'
import type { KioskQrAccess } from '@/api/ConciergeAPI'
import { appendTranscriptDelta, type SpeechTurn } from '@/helpers/transcriptTurns'
import {
  VisitorCallRejectedError,
  type VisitorCallEndReason,
  type VisitorCallRejectionCode,
  type VisitorCallStartRequest,
  type VisitorCallStartResponse,
} from '@/api/VisitorCallAPI'
import type { LiveVoiceActivity, LiveVoiceConnection, LiveVoiceOptions } from '@/services/liveVoiceTransport'
import { VisitorAccessGoneError, VisitorRequestError, type VisitorSessionClient } from '@/services/visitorSessionClient'
import { startCallClosingAssist, type ClosingAssistHandle, type ClosingAssistSource } from '@/services/callClosingAssist'
import type { DirectCallSignalingKind, DirectCallVisitorEvent } from '@/helpers/directCall'
import type { DirectCallMedia, DirectCallMediaOptions } from '@/services/directCallTransport'
import { VisitorDirectCall, type VisitorDirectCallState } from '@/services/visitorDirectCall'

/**
 * La sesión del visitante dura 20 min y una llamada hasta `maxCallSeconds` (360 por defecto): antes de llamar se
 * renueva si le queda menos que esto, para que la llamada completa quepa en la sesión.
 */
export const CALL_SESSION_MIN_REMAINING_MS = 8 * 60_000
/** Con la llamada viva, la sesión se renueva (misma identidad) cuando le queda esto. */
export const CALL_SESSION_RENEW_BEFORE_MS = 2 * 60_000
/** Cuánto se espera al socket antes de iniciar la llamada; si no conecta, se llama igual. */
export const CALL_SOCKET_WAIT_MS = 1_500
/** Tope para que la voz quede operativa tras enviar el offer. */
export const CALL_VOICE_CONNECT_TIMEOUT_MS = 20_000
/** Consulta de `/status` mientras se espera al residente o no hay socket (el límite del servidor es 40/min). */
export const CALL_STATUS_POLL_MS = 3_000
/** Aprobada sin resultado del ingreso por más de esto: se informa como "no se abrió" (nunca "pasa"). */
export const CALL_APPROVAL_PROCESSING_LIMIT_MS = 30_000
/** Enlace de voz interrumpido sin señales de vida en este plazo: la llamada se da por cortada. */
export const CALL_TRANSPORT_GRACE_MS = 8_000
/** `session.closed` por el canal de voz sin `call_ended` por el socket: margen antes de cerrar. */
export const CALL_SESSION_CLOSED_GRACE_MS = 3_000
/** Red de seguridad: el backend corta en `maxCallSeconds`; si su aviso no llega, se cuelga con este margen. */
export const CALL_MAX_MARGIN_MS = 15_000
/** Última consulta de `/status` al terminar la llamada, para no mostrar un resultado equivocado. */
export const CALL_FINAL_RECONCILE_TIMEOUT_MS = 4_000
/** `call_ended handoff` sin el `direct_call ringing` que lo acompaña: pasado esto se cierra como una llamada terminada. */
export const CALL_HANDOFF_WITHOUT_RINGING_MS = 5_000

export type VisitorCallProblem =
  | VisitorCallRejectionCode
  | 'mic-denied'
  | 'mic-missing'
  | 'mic-busy'
  | 'offline'
  | 'voice-unavailable'
  | 'session'
  | 'unexpected'

export type VisitorCallOutcome =
  | ResidentOutcome
  /** El residente no respondió a tiempo. */
  | 'no-response'
  /** La solicitud se cerró sin respuesta. */
  | 'closed'
  /** La llamada terminó sin que hubiera una solicitud pendiente. */
  | 'finished'
  | 'hung-up'
  | 'connection-lost'

export type VisitorCallPhase = 'idle' | 'starting' | 'live' | 'ended'

/** Lo que Sofía va registrando. Solo en memoria: se borra al volver al inicio. */
export interface VisitorCollectedData {
  name?: string
  document?: string
  plate?: string
  reason?: string
}

export interface VisitorCallState {
  phase: VisitorCallPhase
  /** Con `starting`: pidiendo el micrófono o abriendo la llamada. */
  startStep: 'microphone' | 'connecting' | null
  /** Casa que se llamó (o el código exacto que encontró Sofía). */
  house: string | null
  activity: LiveVoiceActivity
  awaitingResident: boolean
  /** Decisión del residente, apenas se conoce (la llamada sigue hasta que Sofía se despide). */
  decision: ResidentOutcome | null
  /** Con una aprobación: qué se abre (puerta o portón), si el backend lo informa. */
  access: KioskQrAccess | null
  collected: VisitorCollectedData
  /** Transcripción en memoria; puede traer el RUT: no se guarda ni se registra. */
  turns: SpeechTurn[]
  /** Por qué no se pudo iniciar (vuelve a `idle`). */
  problem: VisitorCallProblem | null
  /** Con `ended`; `null` un instante mientras se confirma el resultado. */
  outcome: VisitorCallOutcome | null
  microphoneLost: boolean
  /** El navegador bloqueó el sonido: hace falta un toque para activarlo. */
  audioBlocked: boolean
  /** El enlace de voz se interrumpió y se está recuperando. */
  unstable: boolean
  /** El backend anunció el cierre ordenado (`closing`): "La llamada terminará en unos segundos". */
  closing: boolean
  /**
   * Llamada directa con el residente (Sofía ya no está): `ringing` "Te estamos comunicando", `connected`
   * "Hablando con el residente", `ended` (con `requestPending`: "Esperando la decisión del residente").
   */
  direct: VisitorDirectCallState | null
}

export const INITIAL_CALL_STATE: VisitorCallState = {
  phase: 'idle',
  startStep: null,
  house: null,
  activity: 'idle',
  awaitingResident: false,
  decision: null,
  access: null,
  collected: {},
  turns: [],
  problem: null,
  outcome: null,
  microphoneLost: false,
  audioBlocked: false,
  unstable: false,
  closing: false,
  direct: null,
}

export interface VisitorCallSocket {
  connect: () => void
  refreshAuth: () => void
  reconnectNow: () => void
  isConnected: () => boolean
  whenConnected: (timeoutMs: number) => Promise<boolean>
  on: (event: string, handler: (payload: unknown) => void) => () => void
  disconnect: () => void
}

export interface VisitorCallApi {
  start: (visitorToken: string, request: VisitorCallStartRequest) => Promise<VisitorCallStartResponse>
  end: (visitorToken: string, sessionId: string, reason: VisitorCallEndReason) => Promise<void>
  status: (visitorToken: string, sessionId: string) => Promise<unknown>
  endOnUnload: (visitorToken: string, sessionId: string) => void
}

/** Señalización de la llamada directa con la sesión del visitante (`X-Visitor-Token`). */
export interface VisitorDirectCallHttp {
  signal: (visitorToken: string, sessionId: string, kind: DirectCallSignalingKind, callId: string, offer: string) => Promise<string>
  end: (visitorToken: string, sessionId: string) => Promise<void>
}

export interface VisitorCallDeps {
  session: Pick<VisitorSessionClient, 'ensureSession' | 'renew' | 'request' | 'peekSession'>
  api: VisitorCallApi
  socket: VisitorCallSocket
  connectVoice: (options: LiveVoiceOptions<VisitorCallStartResponse>) => Promise<LiveVoiceConnection<VisitorCallStartResponse>>
  requestMicrophone: () => Promise<MediaStream>
  /** El afiche perdió vigencia: la página entera pasa a ese aviso. */
  onGone: () => void
  now?: () => number
  isPageVisible?: () => boolean
  /** Corte asistido del cierre (por defecto, Web Audio). Inyectable para pruebas. */
  startClosingAssist?: (source: ClosingAssistSource, onHangUp: () => void) => ClosingAssistHandle | null
  /** Llamada directa con el residente. Sin ella, un `direct_call` no se puede atender (se espera la decisión). */
  directCall?: VisitorDirectCallHttp
  /** Medios de la llamada directa (por defecto, WHIP/WHEP reales). Inyectable para pruebas. */
  connectDirectMedia?: (options: DirectCallMediaOptions) => Promise<DirectCallMedia>
}

type Timer = ReturnType<typeof setTimeout>

const CANCELLED = 'Conexión de voz cancelada'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function microphoneProblem(error: unknown): VisitorCallProblem {
  const name = isRecord(error) && typeof error.name === 'string' ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'mic-denied'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'mic-missing'
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'mic-busy'
  return 'mic-denied'
}

function startProblem(error: unknown): VisitorCallProblem {
  if (error instanceof VisitorCallRejectedError) return error.code
  if (error instanceof VisitorRequestError) {
    if (error.kind === 'server') return 'voice-unavailable'
    // Cualquier 429 se trata como "demasiadas llamadas" (deriva a portería), traiga o no `code`.
    if (error.kind === 'rate-limited') return 'too_many_calls'
    return error.kind
  }
  if (error instanceof ApiError) {
    if (error.networkFailure) return 'offline'
    if (error.status === 401) return 'session'
    if (error.status === 429) return 'too_many_calls'
    // 400: el servidor no aceptó esa casa tal como se escribió (mismo texto que una casa que no se puede llamar).
    if (error.status === 400) return 'house_unavailable'
    if (error.status === 408 || (error.status !== null && error.status >= 500)) return 'voice-unavailable'
    return 'unexpected'
  }
  // El transporte de voz no llegó a quedar operativo (tiempo agotado, WebRTC falló).
  return 'voice-unavailable'
}

/**
 * Una llamada de voz del visitante con Sofía, de principio a fin, sin React: pide el micrófono, renueva la sesión
 * si hace falta, negocia la voz, sigue los eventos del backend (socket, con respaldo por consulta de `/status`) y
 * garantiza que la llamada no quede viva si la página la abandona. La decisión de abrir es SIEMPRE del backend:
 * aquí solo se muestra.
 */
export class VisitorCallController {
  private state: VisitorCallState = INITIAL_CALL_STATE
  private readonly listeners = new Set<() => void>()
  private readonly deps: VisitorCallDeps
  private readonly now: () => number
  private readonly isPageVisible: () => boolean

  private attempt = 0
  private disposed = false
  private voice: LiveVoiceConnection<VisitorCallStartResponse> | null = null
  private connectAbort: AbortController | null = null
  private sessionId: string | null = null
  private socketToken: string | null = null
  private notified = false
  private processingSince: number | null = null
  private polling = false
  private lastConnectionState: RTCPeerConnectionState | null = null
  private readonly earlyEnds = new Map<string, VoiceCallEndReason>()
  private connecting = false
  private unsubscribeVoiceEvents: (() => void) | null = null
  private unsubscribeResponse: (() => void) | null = null
  private audio: HTMLAudioElement | null = null
  private closingAssist: ClosingAssistHandle | null = null
  /** Micrófono de la llamada: tras el traspaso lo usa la llamada directa y lo detiene este controlador. */
  private microphone: MediaStream | null = null
  /** Dónde suena el residente (activado en el mismo toque que el de Sofía). */
  private directAudio: HTMLAudioElement | null = null
  private directCall: VisitorDirectCall | null = null
  /** Sofía ya no está (`call_ended handoff`): la sesión sigue con el residente. */
  private handedOff = false
  private handoffTimer: Timer | null = null

  private pollTimer: Timer | null = null
  private transportTimer: Timer | null = null
  private sessionClosedTimer: Timer | null = null
  private maxCallTimer: Timer | null = null
  private renewTimer: Timer | null = null

  constructor(deps: VisitorCallDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.isPageVisible = deps.isPageVisible ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible')
  }

  getState = (): VisitorCallState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Hay una llamada en curso o abriéndose (lo que no se debe abandonar sin colgar). */
  isActive(): boolean {
    return this.state.phase === 'starting' || this.state.phase === 'live'
  }

  /**
   * Inicia la llamada. Se llama DESPUÉS del "Continuar" del aviso de privacidad: es el único lugar que pide el
   * micrófono. `audio` es el elemento ya activado por ese toque (políticas de reproducción de iOS).
   */
  async start(houseNumber: string, audio: HTMLAudioElement | null = null, directAudio: HTMLAudioElement | null = null): Promise<void> {
    if (this.disposed || this.isActive()) return
    const attempt = ++this.attempt
    const isCurrent = () => !this.disposed && this.attempt === attempt
    this.audio = audio
    this.directAudio = directAudio
    this.handedOff = false
    this.resetCallMemory()
    this.set({ ...INITIAL_CALL_STATE, phase: 'starting', startStep: 'microphone', house: houseNumber })

    let microphone: MediaStream
    try {
      microphone = await this.deps.requestMicrophone()
    } catch (error) {
      if (isCurrent()) this.fail(microphoneProblem(error))
      return
    }
    if (!isCurrent()) {
      stopTracks(microphone)
      return
    }
    this.set({ startStep: 'connecting' })

    const abort = new AbortController()
    let startedSessionId: string | null = null
    let endedEarly: VoiceCallEndReason | null = null

    try {
      const session = await this.deps.session.ensureSession(CALL_SESSION_MIN_REMAINING_MS)
      if (!isCurrent()) throw new Error(CANCELLED)
      this.listenToVoiceEvents()
      // Una sesión renovada trae otro token: el socket rehace el handshake con él (misma identidad, misma sala).
      if (this.socketToken !== null && this.socketToken !== session.visitorToken) this.deps.socket.refreshAuth()
      else this.deps.socket.connect()
      this.socketToken = session.visitorToken
      await this.deps.socket.whenConnected(CALL_SOCKET_WAIT_MS)
      if (!isCurrent()) throw new Error(CANCELLED)

      this.connecting = true
      this.connectAbort = abort
      this.microphone = microphone
      const connection = await this.deps.connectVoice({
        microphone,
        signal: abort.signal,
        startTimeoutMs: CALL_VOICE_CONNECT_TIMEOUT_MS,
        ...(audio ? { audio } : {}),
        negotiate: async (sdpOffer) => {
          // Un 401 reabre la sesión una vez y reintenta (lo hace `session.request`).
          const response = await this.deps.session.request((token) => this.deps.api.start(token, { houseNumber, sdpOffer }))
          startedSessionId = response.sessionId
          if (!isCurrent()) {
            // Cancelado mientras se creaba: la llamada nueva no debe quedar viva.
            this.endInBackend(response.sessionId, 'cancelled')
            startedSessionId = null
            throw new Error(CANCELLED)
          }
          const early = this.earlyEnds.get(response.sessionId)
          if (early !== undefined) {
            endedEarly = early
            startedSessionId = null
            throw new Error(CANCELLED)
          }
          this.sessionId = response.sessionId
          this.listenToResidentResponse(response.sessionId)
          return response
        },
        callbacks: {
          onActivity: (activity) => {
            if (!isCurrent()) return
            this.clearTimer('transportTimer')
            this.set({ activity, unstable: false })
          },
          onTranscriptDelta: ({ speaker, delta, startMs, endMs }) => {
            if (!isCurrent()) return
            const timing = startMs === undefined ? null : { startMs, endMs: endMs ?? startMs }
            this.set({ turns: appendTranscriptDelta(this.state.turns, speaker, delta, this.now(), timing) })
          },
          onConnectionStateChange: (connectionState) => {
            if (!isCurrent() || this.voice === null || this.directCall !== null) return
            this.lastConnectionState = connectionState
            if (connectionState === 'failed' || connectionState === 'closed') {
              this.connectionLost()
            } else if (connectionState === 'disconnected') {
              this.set({ unstable: true })
              // En segundo plano el sistema puede pausar la red: no se corta hasta que la página vuelva a verse.
              if (this.isPageVisible()) this.armTransportCut()
            } else if (connectionState === 'connected') {
              this.clearTimer('transportTimer')
              this.set({ unstable: false })
            }
          },
          onError: () => {
            if (isCurrent() && this.voice !== null && this.directCall === null && this.isPageVisible()) this.armTransportCut()
          },
          onSessionClosed: () => {
            if (!isCurrent() || this.voice === null || this.directCall !== null || this.sessionClosedTimer !== null) return
            // El `call_ended` del socket trae el motivo real; si no llega, se cierra igual.
            this.sessionClosedTimer = setTimeout(() => {
              this.sessionClosedTimer = null
              // Traspaso al residente: Sofía cerró su sesión, la llamada sigue.
              if (this.directCall !== null || this.handedOff) return
              void this.finishFromBackend('closed')
            }, CALL_SESSION_CLOSED_GRACE_MS)
          },
          onAudioPlaybackBlocked: () => {
            if (isCurrent()) this.set({ audioBlocked: true })
          },
        },
      })

      if (!isCurrent()) {
        connection.close()
        if (startedSessionId !== null && this.sessionId === startedSessionId) this.endCurrentInBackend('cancelled')
        return
      }

      this.voice = connection
      // Corte asistido: con un `closing` del backend, se cuelga (`/end` de siempre) cuando Sofía terminó de sonar y
      // el visitante no habla; el `call_ended` del backend cierra lo local, como siempre.
      this.closingAssist = (this.deps.startClosingAssist ?? startCallClosingAssist)(connection, () => {
        const sessionId = this.sessionId
        if (isCurrent() && sessionId !== null && this.state.phase === 'live') this.endInBackend(sessionId, 'completed')
      })
      // Un 401 al crear la llamada reabrió la sesión con OTRA identidad: el socket debe unirse a la sala nueva.
      const current = this.deps.session.peekSession()?.visitorToken ?? null
      if (current !== null && current !== this.socketToken) {
        this.socketToken = current
        this.deps.socket.refreshAuth()
      }
      this.watchMicrophone(microphone, isCurrent)
      this.set({ phase: 'live', startStep: null, activity: 'speaking' })
      this.maxCallTimer = setTimeout(() => {
        this.maxCallTimer = null
        this.endCurrentInBackend('timeout', false)
        void this.finishFromBackend('timeout')
      }, connection.session.maxCallSeconds * 1_000 + CALL_MAX_MARGIN_MS)
      this.scheduleRenewal()
      this.startPolling()
    } catch (error) {
      // `connectVoice` libera lo suyo al fallar; el micrófono se detiene igual si falló antes de llegar a él.
      stopTracks(microphone)
      if (startedSessionId !== null && this.sessionId === startedSessionId) this.endCurrentInBackend('cancelled')
      if (!isCurrent()) return
      if (endedEarly !== null) {
        // El backend colgó durante el arranque: mismo desenlace que un `call_ended` normal.
        this.set({ phase: 'ended', startStep: null, outcome: endedEarly === 'error' ? 'connection-lost' : 'finished' })
        return
      }
      if (error instanceof VisitorAccessGoneError) {
        this.set({ ...INITIAL_CALL_STATE })
        this.deps.onGone()
        return
      }
      this.fail(startProblem(error))
    } finally {
      this.connecting = false
      this.earlyEnds.clear()
      if (this.connectAbort === abort) this.connectAbort = null
    }
  }

  /** "Cancelar" mientras se pedía el micrófono o se abría la llamada: nada queda vivo. */
  cancelStart(): void {
    if (this.state.phase !== 'starting') return
    this.attempt += 1
    this.clearCallTimers()
    this.closeVoice()
    this.endCurrentInBackend('cancelled')
    this.set({ ...INITIAL_CALL_STATE })
  }

  /**
   * "Colgar", ya confirmado. Hablando con el residente cuelga SOLO esa conversación (la solicitud sigue esperando
   * su decisión); en cualquier otro momento termina la llamada completa.
   */
  hangUp(): void {
    if (!this.isActive()) return
    if (this.directCall?.isLive()) {
      this.directCall.hangUp()
      return
    }
    const decision = this.state.decision
    this.attempt += 1
    this.clearCallTimers()
    this.closeVoice()
    this.endCurrentInBackend('completed')
    this.set({ phase: 'ended', startStep: null, awaitingResident: false, activity: 'idle', unstable: false, outcome: decision ?? 'hung-up' })
  }

  /** Vuelve al estado inicial y borra todo lo de la llamada (datos y transcripción). */
  reset(): void {
    if (this.isActive()) this.hangUp()
    this.resetCallMemory()
    this.set({ ...INITIAL_CALL_STATE })
  }

  /** Un toque del visitante reactiva el sonido que el navegador bloqueó. */
  resumeAudio(): void {
    if (this.directCall !== null) {
      this.directCall.resumePlayback()
      return
    }
    const audio = this.audio
    if (!audio) return
    void audio.play().then(
      () => this.set({ audioBlocked: false }),
      () => undefined,
    )
  }

  /**
   * La página volvió a verse (pestaña al frente, pantalla desbloqueada): el audio pudo seguir, pero los eventos
   * no. Se reconecta el socket y se concilia con `/status`.
   */
  handleVisible(): void {
    if (this.disposed) return
    this.deps.socket.reconnectNow()
    if (this.state.phase !== 'live') return
    if (this.lastConnectionState === 'disconnected') this.armTransportCut()
    void this.pollOnce()
  }

  /** La página pasó a segundo plano: no se corta nada; solo se detiene el plazo de corte del enlace. */
  handleHidden(): void {
    this.clearTimer('transportTimer')
  }

  /** La página se cierra o recarga: la llamada se termina con una petición que sobrevive a la página. */
  handlePageHide(): void {
    if (!this.isActive()) return
    const sessionId = this.sessionId
    const token = this.deps.session.peekSession()?.visitorToken ?? null
    const decision = this.state.decision
    this.attempt += 1
    this.clearCallTimers()
    this.closeVoice()
    this.sessionId = null
    this.stopResidentResponse()
    if (sessionId !== null && token !== null) this.deps.api.endOnUnload(token, sessionId)
    this.set({ phase: 'ended', startStep: null, awaitingResident: false, activity: 'idle', outcome: decision ?? 'hung-up' })
  }

  /** La vista se desmonta: nada queda corriendo ni vivo en el backend. */
  dispose(): void {
    if (this.disposed) return
    this.attempt += 1
    this.clearCallTimers()
    this.closeVoice()
    this.endCurrentInBackend('cancelled')
    this.disposed = true
    this.unsubscribeVoiceEvents?.()
    this.unsubscribeVoiceEvents = null
    this.deps.socket.disconnect()
    this.listeners.clear()
  }

  // ------------------------------------------------------------------ eventos

  private listenToVoiceEvents(): void {
    if (this.unsubscribeVoiceEvents) return
    this.unsubscribeVoiceEvents = this.deps.socket.on(CONCIERGE_VOICE_EVENT, (payload) => {
      const event = parseConciergeVoiceEvent(payload)
      if (event) this.handleVoiceEvent(event)
    })
  }

  private listenToResidentResponse(sessionId: string): void {
    this.stopResidentResponse()
    this.unsubscribeResponse = this.deps.socket.on(`visitor:response:${sessionId}`, (payload) => {
      if (this.sessionId !== sessionId) return
      const outcome = interpretResidentResponsePayload(payload, sessionId)
      if (outcome) this.applyDecision(outcome, readResidentResponseAccess(payload))
    })
  }

  private stopResidentResponse(): void {
    this.unsubscribeResponse?.()
    this.unsubscribeResponse = null
  }

  private handleVoiceEvent(event: ConciergeVoiceEvent): void {
    if (event.sessionId !== this.sessionId) {
      // Carrera de arranque: el `call_ended` puede llegar antes que la respuesta del POST.
      if (event.type === 'call_ended' && this.connecting && this.sessionId === null) {
        this.earlyEnds.set(event.sessionId, event.reason)
      }
      return
    }
    switch (event.type) {
      case 'tool_result':
        this.applyToolResult(event.tool, event.result)
        break
      case 'awaiting_resident':
        if (event.waiting) {
          this.notified = true
          if (this.state.decision !== null) {
            // Ronda nueva (la visita insistió tras un rechazo o se volvió a avisar): la decisión anterior deja de
            // valer y se espera la de la segunda solicitud.
            this.processingSince = null
            this.set({ decision: null, access: null, awaitingResident: true })
            break
          }
        }
        this.set({ awaitingResident: event.waiting && this.state.decision === null })
        break
      case 'closing':
        // Con la llamada directa no hay cierre ordenado de Sofía: el aviso no aparece.
        if (this.directCall !== null || this.handedOff) break
        this.set({ closing: true })
        this.closingAssist?.beginClosing(event.expectFarewell)
        break
      case 'closing_cancelled':
        this.set({ closing: false })
        this.closingAssist?.cancelClosing()
        break
      case 'call_ended':
        if (event.reason === 'handoff') {
          this.handOff()
          break
        }
        // Tras el traspaso la llamada de Sofía ya no existe: su fin no es el de la sesión.
        if (this.handedOff || this.directCall !== null) break
        void this.finishFromBackend(event.reason)
        break
      case 'direct_call':
        this.handleDirectCall(event)
        break
    }
  }

  // ------------------------------------------------------- llamada directa (§17)

  /**
   * Terminó SOLO la voz de Sofía: se cierra su par de OpenAI. El micrófono queda para el residente solo si la
   * llamada directa sigue viva (o aún no llega su `ringing`); si ya terminó, se detiene con la voz (revisión G).
   */
  private handOff(): void {
    if (this.state.phase !== 'live' || this.handedOff) return
    this.handedOff = true
    const keepMicrophone = this.directCall === null || this.directCall.isLive()
    this.clearTimer('sessionClosedTimer')
    this.clearTimer('transportTimer')
    // Su tope era el de la llamada con Sofía; la llamada directa trae el suyo.
    this.clearTimer('maxCallTimer')
    this.closingAssist?.stop()
    this.closingAssist = null
    const voice = this.voice
    this.voice = null
    this.lastConnectionState = null
    try {
      voice?.close(keepMicrophone ? { keepMicrophone: true } : undefined)
    } catch {
      // Ya estaba cerrada.
    }
    if (!keepMicrophone) this.releaseMicrophone()
    this.set({ activity: 'idle', closing: false, unstable: false, audioBlocked: false })
    if (this.directCall === null) {
      // El `ringing` va antes que el traspaso; si no llegó, se espera un momento y luego se concilia.
      this.handoffTimer = setTimeout(() => {
        this.handoffTimer = null
        if (this.directCall === null && this.state.phase === 'live') void this.finishFromBackend('closed')
      }, CALL_HANDOFF_WITHOUT_RINGING_MS)
    }
  }

  private handleDirectCall(event: DirectCallVisitorEvent): void {
    if (this.state.phase !== 'live') return
    if (event.phase === 'ringing') {
      if (this.directCall !== null) return
      this.startDirectCall(event)
      return
    }
    this.directCall?.handle(event)
  }

  private startDirectCall(event: Extract<DirectCallVisitorEvent, { phase: 'ringing' }>): void {
    const sessionId = this.sessionId
    const http = this.deps.directCall
    const microphone = this.microphone
    // Sin micrófono (no debería pasar tras el traspaso) no hay qué publicar: se espera la decisión.
    if (sessionId === null || microphone === null) return
    this.clearTimer('maxCallTimer')
    if (this.handoffTimer !== null) {
      clearTimeout(this.handoffTimer)
      this.handoffTimer = null
    }
    // El aviso de cierre de Sofía no aplica mientras se habla con el residente.
    this.closingAssist?.stop()
    this.closingAssist = null
    // Revisión H: Sofía ya no debe oír a la visita tras su frase de traspaso (misma pista que irá por WHIP).
    this.voice?.muteOutgoing?.()
    const audio = this.directAudio ?? (typeof Audio === 'function' ? new Audio() : null)
    if (audio !== null) audio.autoplay = true
    const directCall = new VisitorDirectCall(event, {
      api: {
        signal: (kind, callId, offer) => {
          if (!http) return Promise.reject(new Error('direct call not supported'))
          return this.deps.session.request((token) => http.signal(token, sessionId, kind, callId, offer))
        },
        end: () => (http ? this.deps.session.request((token) => http.end(token, sessionId)) : Promise.resolve()),
      },
      microphone,
      audio: audio ?? document.createElement('audio'),
      onChange: (direct) => this.onDirectCallChange(directCall, direct),
      ...(this.deps.connectDirectMedia ? { connectMedia: this.deps.connectDirectMedia } : {}),
      now: this.now,
    })
    this.directCall = directCall
    this.set({ direct: directCall.getState(), closing: false })
    directCall.start()
  }

  private onDirectCallChange(directCall: VisitorDirectCall, direct: VisitorDirectCallState): void {
    if (this.directCall !== directCall || this.state.phase !== 'live') return
    this.set({ direct })
    if (direct.phase !== 'ended') return
    // La conversación terminó: el micrófono ya no hace falta.
    this.releaseMicrophone()
    if (this.state.decision !== null) {
      this.finishAfterDirectCall()
      return
    }
    if (direct.requestPending) {
      // Sofía no vuelve: la respuesta llega por `visitor:response` (y `/status` de respaldo).
      this.notified = true
      this.set({ awaitingResident: true })
      this.startPolling()
      return
    }
    if (direct.cause !== 'decided') void this.finishFromBackend('closed')
    // Con `decided` la decisión llega por `visitor:response` (o `/status`).
    else this.startPolling()
  }

  /** La decisión llegó con la conversación ya terminada: fin de la llamada con ese resultado. */
  private finishAfterDirectCall(): void {
    const decision = this.state.decision
    this.attempt += 1
    this.clearCallTimers()
    this.closeVoice()
    this.sessionId = null
    this.stopResidentResponse()
    this.set({ phase: 'ended', startStep: null, activity: 'idle', awaitingResident: false, unstable: false, outcome: decision })
  }

  /**
   * La conversación con el residente terminó: el micrófono ya no hace falta. Antes del traspaso sigue siendo de la
   * voz de Sofía (se detiene cuando ella cierra, ver `handOff`); después, de este controlador.
   */
  private releaseMicrophone(): void {
    if (!this.handedOff) return
    const microphone = this.microphone
    this.microphone = null
    if (microphone) stopTracks(microphone)
  }

  /** Solo presentación: el fin de la llamada llega en `call_ended`, no se deduce de una tool. */
  private applyToolResult(tool: string, result: ToolExecutionResponse): void {
    if (!result.success || !isRecord(result.data)) return
    const data = result.data
    if (tool === 'guardar_datos_visitante' && isRecord(data.saved)) {
      const saved = data.saved
      const previous = this.state.collected
      this.set({
        collected: {
          name: text(saved.nombre) ?? previous.name,
          document: text(saved.rut) ?? previous.document,
          plate: text(saved.patente)?.toUpperCase() ?? previous.plate,
          reason: text(saved.motivo) ?? previous.reason,
        },
        house: text(saved.casa) ?? this.state.house,
      })
    } else if (tool === 'buscar_residente' && data.encontrado === true) {
      const house = text(data.casa)
      if (house) this.set({ house })
    } else if (tool === 'notificar_residente' && data.notificado === true) {
      this.notified = true
      this.set({ awaitingResident: this.state.decision === null })
    }
  }

  private applyDecision(outcome: ResidentOutcome, access: KioskQrAccess | null = null): void {
    if (this.state.decision !== null) return
    this.processingSince = null
    if (this.state.phase === 'ended') {
      this.set({ decision: outcome, access, awaitingResident: false, outcome })
      return
    }
    this.set({ decision: outcome, access, awaitingResident: false })
    // Tras el traspaso nadie más cierra la llamada: si la conversación ya terminó, este es el final.
    if (this.directCall !== null && !this.directCall.isLive()) this.finishAfterDirectCall()
    else if (this.handedOff && this.directCall === null) this.finishAfterDirectCall()
  }

  // ----------------------------------------------------------- consulta de estado

  private startPolling(): void {
    if (this.polling) return
    this.polling = true
    this.scheduleNextPoll()
  }

  private scheduleNextPoll(): void {
    if (!this.polling || this.pollTimer !== null) return
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      const needed = this.state.decision === null && (this.state.awaitingResident || !this.deps.socket.isConnected())
      if (!needed) {
        this.scheduleNextPoll()
        return
      }
      void this.pollOnce().finally(() => this.scheduleNextPoll())
    }, CALL_STATUS_POLL_MS)
  }

  /** Una lectura de `/status`. Los fallos se ignoran: la siguiente lectura (o el socket) trae la respuesta. */
  private async pollOnce(): Promise<void> {
    const sessionId = this.sessionId
    if (sessionId === null || this.state.phase !== 'live') return
    let status: unknown
    try {
      status = await this.deps.session.request((token) => this.deps.api.status(token, sessionId))
    } catch (error) {
      if (error instanceof VisitorAccessGoneError) this.deps.onGone()
      return
    }
    if (this.sessionId !== sessionId || this.state.phase !== 'live') return
    this.applyStatus(status)
  }

  private applyStatus(status: unknown): void {
    const reading = interpretKioskSessionStatus(status)
    switch (reading.kind) {
      case 'resolved':
        this.applyDecision(reading.outcome, readResidentResponseAccess(status))
        break
      case 'processing':
        this.processingSince ??= this.now()
        if (this.now() - this.processingSince >= CALL_APPROVAL_PROCESSING_LIMIT_MS) {
          this.applyDecision('approved-not-opened', readResidentResponseAccess(status))
        }
        break
      case 'closed':
        // La sesión terminó en el backend y el aviso por socket no llegó.
        void this.finishFromBackend('closed')
        break
      case 'waiting':
        if (isRecord(status) && status.residentResponse === 'pending' && isRecord(status) && status.visitId != null) {
          this.notified = true
          if (!this.state.awaitingResident) this.set({ awaitingResident: true })
        }
        break
    }
  }

  // ------------------------------------------------------------------- cierres

  /**
   * El backend colgó (`call_ended`), el canal de voz se cerró o venció el tope: se libera lo local SIN llamar a
   * `/end`. Si había una solicitud al residente y no se conoce su decisión, se consulta una última vez antes de
   * mostrar el resultado.
   */
  private async finishFromBackend(reason: VoiceCallEndReason): Promise<void> {
    if (this.state.phase !== 'live') return
    const sessionId = this.sessionId
    const wasAwaiting = this.state.awaitingResident
    this.attempt += 1
    const attempt = this.attempt
    this.clearCallTimers()
    this.closeVoice()
    this.set({ phase: 'ended', startStep: null, activity: 'idle', awaitingResident: false, unstable: false, outcome: this.state.decision })

    if (this.state.decision === null && this.notified && sessionId !== null && reason !== 'error') {
      const status = await this.finalStatus(sessionId)
      if (this.disposed || this.attempt !== attempt) return
      const reading = interpretKioskSessionStatus(status)
      const access = readResidentResponseAccess(status)
      if (reading.kind === 'resolved') this.applyDecision(reading.outcome, access)
      else if (reading.kind === 'processing') this.applyDecision('approved-not-opened', access)
    }
    this.sessionId = null
    this.stopResidentResponse()
    if (this.state.decision !== null) {
      this.set({ outcome: this.state.decision })
      return
    }
    if (reason === 'error') this.set({ outcome: 'connection-lost' })
    else if (wasAwaiting || this.notified) this.set({ outcome: reason === 'timeout' ? 'no-response' : 'closed' })
    else this.set({ outcome: 'finished' })
  }

  private async finalStatus(sessionId: string): Promise<unknown> {
    let timer: Timer | null = null
    try {
      return await Promise.race([
        this.deps.session.request((token) => this.deps.api.status(token, sessionId)),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CALL_FINAL_RECONCILE_TIMEOUT_MS)
        }),
      ])
    } catch {
      return null
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  /** El enlace de voz se cayó: se cierra todo y se avisa. Una decisión ya conocida se respeta. */
  private connectionLost(): void {
    if (this.state.phase !== 'live') return
    const decision = this.state.decision
    this.attempt += 1
    this.clearCallTimers()
    this.closeVoice()
    this.endCurrentInBackend('cancelled')
    this.set({ phase: 'ended', startStep: null, activity: 'idle', awaitingResident: false, unstable: false, outcome: decision ?? 'connection-lost' })
  }

  private armTransportCut(): void {
    if (this.transportTimer !== null) return
    this.transportTimer = setTimeout(() => {
      this.transportTimer = null
      this.connectionLost()
    }, CALL_TRANSPORT_GRACE_MS)
  }

  private fail(problem: VisitorCallProblem): void {
    this.clearCallTimers()
    this.closeVoice()
    this.set({ ...INITIAL_CALL_STATE, house: this.state.house, problem })
  }

  /** Cierra en el backend la llamada vigente y la olvida. */
  private endCurrentInBackend(reason: VisitorCallEndReason, forget = true): void {
    const sessionId = this.sessionId
    if (sessionId === null) return
    if (forget) {
      this.sessionId = null
      this.stopResidentResponse()
    }
    this.endInBackend(sessionId, reason)
  }

  /** Mejor esfuerzo, con un reintento: si no llega, el backend corta al perder el par WebRTC. */
  private endInBackend(sessionId: string, reason: VisitorCallEndReason): void {
    const send = () => this.deps.session.request((token) => this.deps.api.end(token, sessionId, reason))
    void send().catch((error: unknown) => {
      if (error instanceof ApiError && error.networkFailure) {
        setTimeout(() => void send().catch(() => undefined), CALL_STATUS_POLL_MS)
      }
    })
  }

  private closeVoice(): void {
    this.closingAssist?.stop()
    this.closingAssist = null
    if (this.state.closing) this.set({ closing: false })
    this.closeDirectCall()
    const pending = this.connectAbort
    this.connectAbort = null
    pending?.abort()
    const voice = this.voice
    this.voice = null
    this.lastConnectionState = null
    try {
      voice?.close()
    } catch {
      // Ya estaba cerrada.
    }
  }

  /** Libera la llamada directa y el micrófono que quedó tras el traspaso (todos los cierres pasan por aquí). */
  private closeDirectCall(): void {
    if (this.handoffTimer !== null) {
      clearTimeout(this.handoffTimer)
      this.handoffTimer = null
    }
    const directCall = this.directCall
    this.directCall = null
    directCall?.dispose()
    this.releaseMicrophone()
    this.microphone = null
    this.handedOff = false
  }

  // ------------------------------------------------------------------- sesión

  /** Con la llamada viva, renueva la sesión antes de que venza y rehace el handshake del socket. */
  private scheduleRenewal(): void {
    this.clearTimer('renewTimer')
    const session = this.deps.session.peekSession()
    if (!session) return
    const delay = Math.max(0, session.expiresAtMs - this.now() - CALL_SESSION_RENEW_BEFORE_MS)
    this.renewTimer = setTimeout(() => {
      this.renewTimer = null
      if (this.state.phase !== 'live') return
      this.deps.session.renew().then(
        (renewed) => {
          if (this.state.phase !== 'live') return
          if (renewed.visitorToken !== this.socketToken) {
            this.socketToken = renewed.visitorToken
            this.deps.socket.refreshAuth()
          }
          this.scheduleRenewal()
        },
        (error: unknown) => {
          if (error instanceof VisitorAccessGoneError) this.deps.onGone()
        },
      )
    }, delay)
  }

  // ------------------------------------------------------------------ utilidades

  private watchMicrophone(microphone: MediaStream, isCurrent: () => boolean): void {
    microphone.getTracks().forEach((track) => {
      if (typeof track.addEventListener !== 'function') return
      track.addEventListener('ended', () => {
        if (isCurrent() && this.state.phase === 'live') this.set({ microphoneLost: true })
      })
    })
  }

  private resetCallMemory(): void {
    this.notified = false
    this.processingSince = null
    this.earlyEnds.clear()
  }

  private clearCallTimers(): void {
    this.polling = false
    this.clearTimer('pollTimer')
    this.clearTimer('transportTimer')
    this.clearTimer('sessionClosedTimer')
    this.clearTimer('maxCallTimer')
    this.clearTimer('renewTimer')
  }

  private clearTimer(name: 'pollTimer' | 'transportTimer' | 'sessionClosedTimer' | 'maxCallTimer' | 'renewTimer'): void {
    const timer = this[name]
    if (timer !== null) {
      clearTimeout(timer)
      this[name] = null
    }
  }

  private set(patch: Partial<VisitorCallState>): void {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }
}

function stopTracks(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop())
}
