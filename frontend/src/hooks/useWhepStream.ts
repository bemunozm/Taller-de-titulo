import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { isAxiosError } from 'axios'
import api from '@/lib/axios'
import { ApiError } from '@/helpers/httpErrors'
import type { StreamQuality } from '@/types/index'

export type WhepStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'failed'
export type WhepFailure = 'forbidden' | 'unreachable'

export interface WhepState {
  status: WhepStatus
  /** Reintento en curso (1 a `WHEP_MAX_RETRIES`); 0 si no hay. */
  attempt: number
  failure: WhepFailure | null
}

export const WHEP_MAX_RETRIES = 3
export const WHEP_RETRY_BASE_DELAY_MS = 1500
/** El backoff varía entre 0,75x y 1,25x para que los cuadros del mosaico no reintenten a la vez. */
export const WHEP_RETRY_JITTER_MIN = 0.75
export const WHEP_RETRY_JITTER_SPAN = 0.5
export const WHEP_ICE_GATHER_TIMEOUT_MS = 3000
/** Un `disconnected` suele recuperarse solo: se le da margen antes de reconectar. */
export const WHEP_DISCONNECT_GRACE_MS = 3000
/** `failed` y `closed` no se recuperan. */
export const WHEP_LOST_DELAY_MS = 250

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]

/** What a negotiation needs: the browser's offer (ICE already gathered) and the requested quality. */
export interface WhepNegotiationRequest {
  cameraId: string
  offer: string
  quality: StreamQuality
  signal: AbortSignal
}

/** The SDP answer and the quality the server really served. */
export interface WhepNegotiationResult {
  answer: string
  quality: StreamQuality
}

/**
 * Sends the offer to the backend and returns the answer. By default the camera wall's `POST /streams/whep`; the
 * direct call injects its own route (entrance cameras, only for the resident who answered). A 403 (axios error or
 * `ApiError`) is a final "forbidden"; anything else is retried with the usual backoff.
 */
export type WhepNegotiator = (request: WhepNegotiationRequest) => Promise<WhepNegotiationResult>

/** `POST /streams/whep` (camera wall). Auth by httpOnly cookie (better-auth): `api` already sends `withCredentials`. */
export const negotiateCameraWhep: WhepNegotiator = async ({ cameraId, offer, quality, signal }) => {
  const response = await api.post('/streams/whep', { offer, cameraMount: cameraId, ...(quality === 'sub' ? { quality } : {}) }, { signal })
  const answer: unknown = response.data?.answer ?? response.data
  if (typeof answer !== 'string') throw new Error('invalid-whep-answer')
  // Un backend viejo no informa la calidad: era la principal.
  return { answer, quality: response.data?.quality === 'sub' ? 'sub' : 'main' }
}

function isForbidden(error: unknown): boolean {
  return (isAxiosError(error) && error.response?.status === 403) || (error instanceof ApiError && error.status === 403)
}

const IDLE: WhepState = { status: 'idle', attempt: 0, failure: null }
const CONNECTING: WhepState = { status: 'connecting', attempt: 0, failure: null }

/** Aplica el jitter al retardo; `random` devuelve un valor en [0, 1). */
export function withRetryJitter(delayMs: number, random: () => number = Math.random): number {
  return delayMs * (WHEP_RETRY_JITTER_MIN + random() * WHEP_RETRY_JITTER_SPAN)
}

interface UseWhepStreamOptions {
  /** Id o `mountPath` de la cámara en el servidor de medios. */
  cameraId: string
  /** Con `false` no hay conexión: se cierra y se libera el stream. */
  enabled: boolean
  videoRef: RefObject<HTMLVideoElement | null>
  /**
   * Retardo (ms) antes de la PRIMERA negociación de este visor, para escalonar
   * los cuadros de un mosaico. No afecta a "Reintentar" ni a las reanudaciones
   * tras una pausa.
   */
  startDelayMs?: number
  /**
   * Calidad pedida (por defecto `main`). Solo `sub` viaja en la petición, así un
   * backend sin sub-stream recibe exactamente lo de siempre. Cambiarla con el
   * hook montado cierra la conexión y negocia otra.
   */
  quality?: StreamQuality
  /** Fuente de azar del jitter del backoff (inyectable en tests). */
  random?: () => number
  /** Negociación propia (p. ej. las cámaras de la entrada durante una llamada directa). Por defecto `/streams/whep`. */
  negotiate?: WhepNegotiator
}

interface WhepStream extends WhepState {
  /** Calidad que el servidor sirvió de verdad (puede ser `main` aunque se pidiera `sub`). */
  servedQuality: StreamQuality
  /** Vuelve a conectar desde cero (tras agotar los reintentos). */
  retry: () => void
}

function waitForIceGathering(pc: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete' || signal.aborted) {
      resolve()
      return
    }

    const finish = () => {
      clearTimeout(timer)
      pc.removeEventListener('icecandidate', onCandidate)
      pc.removeEventListener('icegatheringstatechange', onStateChange)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (event.candidate === null) finish()
    }
    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }

    const timer = setTimeout(finish, WHEP_ICE_GATHER_TIMEOUT_MS)
    pc.addEventListener('icecandidate', onCandidate)
    pc.addEventListener('icegatheringstatechange', onStateChange)
    signal.addEventListener('abort', finish)
  })
}

function releaseVideo(video: HTMLVideoElement | null): void {
  if (!video) return
  const stream = video.srcObject as MediaStream | null
  stream?.getTracks?.().forEach((track) => track.stop())
  video.srcObject = null
}

/**
 * Conexión WebRTC/WHEP de una cámara, con la negociación y el backoff de
 * siempre (1,5 s, 3 s y 6 s). Se desconecta sola cuando `enabled` pasa a
 * `false` y limpia conexión, tracks, timers y peticiones al desmontar o al
 * cambiar de cámara: ninguna reconexión sobrevive a su dueño.
 */
export function useWhepStream({
  cameraId,
  enabled,
  videoRef,
  startDelayMs = 0,
  quality = 'main',
  random = Math.random,
  negotiate = negotiateCameraWhep,
}: UseWhepStreamOptions): WhepStream {
  const [state, setState] = useState<WhepState>(enabled ? CONNECTING : IDLE)
  const [servedQuality, setServedQuality] = useState<StreamQuality>('main')
  const [session, setSession] = useState(0)
  const hasStartedRef = useRef(false)
  const startDelayRef = useRef(startDelayMs)
  startDelayRef.current = startDelayMs
  const randomRef = useRef(random)
  randomRef.current = random
  // La negociación no reinicia la conexión por cambiar de identidad (la cámara y la calidad sí).
  const negotiateRef = useRef(negotiate)
  negotiateRef.current = negotiate

  const retry = useCallback(() => setSession((current) => current + 1), [])

  useEffect(() => {
    if (!enabled) {
      setState(IDLE)
      setServedQuality('main')
      return
    }

    setState(CONNECTING)
    setServedQuality('main')

    const video = videoRef.current
    const abort = new AbortController()
    let disposed = false
    let attempt = 0
    let pc: RTCPeerConnection | null = null
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let lostTimer: ReturnType<typeof setTimeout> | undefined

    const closeConnection = () => {
      clearTimeout(lostTimer)
      if (!pc) return
      // Sin handlers primero: cerrar no debe disparar otra reconexión.
      pc.ontrack = null
      pc.onconnectionstatechange = null
      pc.close()
      pc = null
    }

    const fail = (failure: WhepFailure) => {
      closeConnection()
      setState({ status: 'failed', attempt: 0, failure })
    }

    const scheduleRetry = () => {
      if (disposed) return
      closeConnection()
      attempt += 1
      if (attempt > WHEP_MAX_RETRIES) {
        fail('unreachable')
        return
      }
      setState({ status: 'reconnecting', attempt, failure: null })
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void connect()
      }, withRetryJitter(WHEP_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), randomRef.current))
    }

    const connect = async () => {
      const current = new RTCPeerConnection({ iceServers: ICE_SERVERS })
      pc = current

      current.ontrack = (event) => {
        if (pc !== current || !video) return
        const stream = event.streams[0]
        if (stream) video.srcObject = stream
      }

      current.onconnectionstatechange = () => {
        if (pc !== current || disposed) return
        const connectionState = current.connectionState
        if (connectionState === 'connected') {
          clearTimeout(lostTimer)
          attempt = 0
          setState({ status: 'live', attempt: 0, failure: null })
        } else if (connectionState === 'disconnected' || connectionState === 'failed' || connectionState === 'closed') {
          clearTimeout(lostTimer)
          lostTimer = setTimeout(
            () => {
              if (pc === current) scheduleRetry()
            },
            connectionState === 'disconnected' ? WHEP_DISCONNECT_GRACE_MS : WHEP_LOST_DELAY_MS,
          )
        }
      }

      try {
        // La oferta debe traer sección de video y credenciales ICE.
        current.addTransceiver('video', { direction: 'recvonly' })
        const offer = await current.createOffer()
        await current.setLocalDescription(offer)
        await waitForIceGathering(current, abort.signal)
        if (pc !== current) return

        const negotiation = await negotiateRef.current({
          cameraId,
          offer: current.localDescription?.sdp ?? offer.sdp ?? '',
          quality,
          signal: abort.signal,
        })
        if (pc !== current) return

        // Antes de aplicar la respuesta: `live` solo llega después, así que nunca se ve "en vivo" con la calidad aún por conocer.
        setServedQuality(negotiation.quality)
        await current.setRemoteDescription({ type: 'answer', sdp: negotiation.answer })
      } catch (error) {
        // Una conexión reemplazada o cerrada ya no es asunto de nadie.
        if (pc !== current || disposed) return
        if (isForbidden(error)) {
          fail('forbidden')
        } else {
          scheduleRetry()
        }
      }
    }

    const initialDelay = hasStartedRef.current || session > 0 ? 0 : startDelayRef.current
    if (initialDelay > 0) {
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        hasStartedRef.current = true
        void connect()
      }, initialDelay)
    } else {
      hasStartedRef.current = true
      void connect()
    }

    return () => {
      disposed = true
      abort.abort()
      clearTimeout(retryTimer)
      closeConnection()
      releaseVideo(video)
    }
  }, [cameraId, enabled, quality, session, videoRef])

  return { ...state, servedQuality, retry }
}
