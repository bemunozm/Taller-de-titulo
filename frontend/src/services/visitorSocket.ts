import { io, type ManagerOptions, type Socket, type SocketOptions } from 'socket.io-client'

type EventHandler = (payload: unknown) => void
type AuthCallback = (data: Record<string, unknown>) => void
export type VisitorSocketFactory = (url: string, options: Partial<ManagerOptions & SocketOptions>) => Socket

/** Reintentos tras un corte de red: los hace socket.io solo, en este rango. */
export const VISITOR_SOCKET_RETRY_BASE_MS = 1_000
export const VISITOR_SOCKET_RETRY_MAX_MS = 8_000
/**
 * Reconexiones A MANO por vida del cliente (una llamada): tras un rechazo del handshake o un corte del servidor
 * socket.io no reintenta solo. El tope evita un bucle contra un afiche rotado (el servidor además bloquea una IP
 * con 20 rechazos en 10 minutos); agotado, la llamada sigue con el respaldo por consulta de `/status`.
 */
export const VISITOR_SOCKET_MAX_MANUAL_RECONNECTS = 5

export interface VisitorSocketOptions {
  /**
   * Token de la sesión para el handshake. `fresh` pide uno renovado: el servidor acaba de rechazar o de cortar
   * el anterior (venció, o el afiche se rotó).
   */
  getToken: (fresh: boolean) => Promise<string>
  /** Base del servidor de sockets; por defecto `VITE_WS_URL`. Sin ella no hay socket. */
  url?: string | null
  createSocket?: VisitorSocketFactory
}

function defaultUrl(): string | null {
  const base: unknown = import.meta.env.VITE_WS_URL
  return typeof base === 'string' && base.trim() !== '' ? base.trim() : null
}

/**
 * Socket del celular de un visitante en el namespace `/visitor` (`auth: { visitorToken }`). Solo ESCUCHA:
 * `concierge:voice_event` y `visitor:response:<sessionId>` de la llamada propia. Es un respaldo en tiempo real:
 * si no conecta, la llamada funciona igual con la consulta de `/status`.
 *
 * El servidor corta el socket al vencer el token y al rotar o deshabilitar el afiche, y rechaza el handshake con
 * `unauthorized`. En ambos casos se reconecta a mano con un token renovado, con espera creciente y un tope.
 */
export class VisitorSocketClient {
  private readonly getToken: (fresh: boolean) => Promise<string>
  private readonly createSocket: VisitorSocketFactory
  private readonly url: string | null
  private socket: Socket | null = null
  private readonly handlers = new Map<string, Set<EventHandler>>()
  private readonly connectionListeners = new Set<(connected: boolean) => void>()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private manualReconnects = 0
  private needsFreshToken = false
  /** No se pudo obtener un token: no se reintenta a mano hasta que se pida explícitamente (`refreshAuth`). */
  private halted = false

  constructor({ getToken, url, createSocket = io }: VisitorSocketOptions) {
    this.getToken = getToken
    this.createSocket = createSocket
    this.url = url === undefined ? defaultUrl() : url
  }

  /** Abre el socket (idempotente). Sin URL configurada no hace nada. */
  connect(): void {
    if (this.socket || this.url === null) return

    const socket = this.createSocket(`${this.url.replace(/\/+$/, '')}/visitor`, {
      // Función: cada intento de conexión (también los automáticos) lleva el token vigente en ese momento.
      auth: (callback: AuthCallback) => {
        const fresh = this.needsFreshToken
        this.getToken(fresh).then(
          (visitorToken) => {
            if (fresh) this.needsFreshToken = false
            callback({ visitorToken })
          },
          // Sin token (sesión sin vigencia, 429 del servidor) no se insiste: cada handshake inválido suma al
          // bloqueo por IP. La llamada sigue con la consulta de `/status`.
          () => {
            this.halted = true
            callback({})
          },
        )
      },
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: VISITOR_SOCKET_RETRY_BASE_MS,
      reconnectionDelayMax: VISITOR_SOCKET_RETRY_MAX_MS,
    })

    socket.on('connect', () => this.notifyConnection(true))
    socket.on('connect_error', () => {
      this.notifyConnection(false)
      // `active === false`: lo rechazó el middleware del servidor y socket.io no reintenta.
      if (!socket.active) this.scheduleManualReconnect()
    })
    socket.on('disconnect', (reason) => {
      this.notifyConnection(false)
      if (reason === 'io server disconnect') this.scheduleManualReconnect()
    })
    socket.onAny((event: string, payload: unknown) => {
      this.handlers.get(event)?.forEach((handler) => handler(payload))
    })

    this.socket = socket
  }

  /** La sesión se renovó: se vuelve a hacer el handshake para que el socket quede con el token nuevo. */
  refreshAuth(): void {
    const socket = this.socket
    if (!socket) {
      this.connect()
      return
    }
    this.clearRetry()
    this.halted = false
    socket.disconnect()
    socket.connect()
  }

  /** Reintenta ya (la pestaña volvió a verse, o volvió la red). Con el socket conectado no hace nada. */
  reconnectNow(): void {
    const socket = this.socket
    if (!socket || socket.connected || this.halted) return
    this.clearRetry()
    socket.disconnect()
    socket.connect()
  }

  isConnected(): boolean {
    return this.socket?.connected === true
  }

  /** Espera la conexión hasta `timeoutMs`; resuelve con si quedó conectado. Nunca rechaza. */
  whenConnected(timeoutMs: number): Promise<boolean> {
    if (this.isConnected()) return Promise.resolve(true)
    if (!this.socket) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const settle = (connected: boolean) => {
        clearTimeout(timer)
        this.connectionListeners.delete(listener)
        resolve(connected)
      }
      const listener = (connected: boolean) => {
        if (connected) settle(true)
      }
      const timer = setTimeout(() => settle(this.isConnected()), timeoutMs)
      this.connectionListeners.add(listener)
    })
  }

  /** Suscribe un handler a un evento. Vive en el cliente, no en el socket: sobrevive reconexiones. */
  on(event: string, handler: EventHandler): () => void {
    let eventHandlers = this.handlers.get(event)
    if (!eventHandlers) {
      eventHandlers = new Set()
      this.handlers.set(event, eventHandlers)
    }
    eventHandlers.add(handler)
    return () => {
      const current = this.handlers.get(event)
      current?.delete(handler)
      if (current?.size === 0) this.handlers.delete(event)
    }
  }

  disconnect(): void {
    this.clearRetry()
    this.manualReconnects = 0
    this.needsFreshToken = false
    this.halted = false
    this.connectionListeners.clear()
    if (this.socket) {
      this.socket.offAny()
      this.socket.removeAllListeners()
      this.socket.disconnect()
      this.socket = null
    }
  }

  private notifyConnection(connected: boolean): void {
    this.connectionListeners.forEach((listener) => listener(connected))
  }

  private scheduleManualReconnect(): void {
    if (!this.socket || this.halted || this.retryTimer !== null || this.manualReconnects >= VISITOR_SOCKET_MAX_MANUAL_RECONNECTS) return
    const delay = Math.min(VISITOR_SOCKET_RETRY_MAX_MS, VISITOR_SOCKET_RETRY_BASE_MS * 2 ** this.manualReconnects)
    this.manualReconnects += 1
    this.needsFreshToken = true
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.socket?.connect()
    }, delay)
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}
