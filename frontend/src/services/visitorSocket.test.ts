import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Socket } from 'socket.io-client'
import { VISITOR_SOCKET_MAX_MANUAL_RECONNECTS, VISITOR_SOCKET_RETRY_BASE_MS, VisitorSocketClient, type VisitorSocketFactory } from './visitorSocket'

type Listener = (...args: unknown[]) => void
type AuthOption = (callback: (data: Record<string, unknown>) => void) => void

class FakeIoSocket {
  connected = false
  active = true
  private readonly listeners = new Map<string, Listener[]>()
  private anyListener: Listener | null = null
  connect = vi.fn(() => this)
  disconnect = vi.fn(() => {
    this.connected = false
    return this
  })
  on(event: string, listener: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    return this
  }
  onAny(listener: Listener) {
    this.anyListener = listener
    return this
  }
  offAny() {
    this.anyListener = null
    return this
  }
  removeAllListeners() {
    this.listeners.clear()
    return this
  }
  fire(event: string, ...args: unknown[]): void {
    this.listeners.get(event)?.forEach((listener) => listener(...args))
  }
  serverEmit(event: string, payload: unknown): void {
    this.anyListener?.(event, payload)
  }
}

function setup(getToken = vi.fn(async (fresh: boolean): Promise<string> => (fresh ? 'vt-fresh' : 'vt-1'))) {
  const sockets: Array<{ socket: FakeIoSocket; url: string; auth: AuthOption }> = []
  const createSocket: VisitorSocketFactory = (url, options) => {
    const socket = new FakeIoSocket()
    sockets.push({ socket, url, auth: options.auth as unknown as AuthOption })
    return socket as unknown as Socket
  }
  const client = new VisitorSocketClient({ getToken, url: 'https://ws.test/', createSocket })
  return { client, sockets, getToken }
}

async function handshakeToken(auth: AuthOption): Promise<Record<string, unknown>> {
  return new Promise((resolve) => auth(resolve))
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('VisitorSocketClient', () => {
  it('conecta al namespace /visitor con el token de la sesión en el handshake', async () => {
    const { client, sockets } = setup()
    client.connect()
    client.connect()
    expect(sockets).toHaveLength(1)
    expect(sockets[0].url).toBe('https://ws.test/visitor')
    await expect(handshakeToken(sockets[0].auth)).resolves.toEqual({ visitorToken: 'vt-1' })
  })

  it('sin URL configurada no abre nada', () => {
    const createSocket = vi.fn()
    const client = new VisitorSocketClient({ getToken: async () => 'vt', url: null, createSocket })
    client.connect()
    expect(createSocket).not.toHaveBeenCalled()
  })

  it('entrega los eventos a los handlers y deja de hacerlo al desuscribir', () => {
    const { client, sockets } = setup()
    client.connect()
    const handler = vi.fn()
    const off = client.on('concierge:voice_event', handler)
    sockets[0].socket.serverEmit('concierge:voice_event', { type: 'x' })
    off()
    sockets[0].socket.serverEmit('concierge:voice_event', { type: 'y' })
    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({ type: 'x' })
  })

  it('el servidor corta el socket (token vencido o afiche rotado): reconecta a mano con un token renovado', async () => {
    const { client, sockets, getToken } = setup()
    client.connect()
    const { socket, auth } = sockets[0]
    socket.fire('disconnect', 'io server disconnect')
    expect(socket.connect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(VISITOR_SOCKET_RETRY_BASE_MS)
    expect(socket.connect).toHaveBeenCalledTimes(1)
    await expect(handshakeToken(auth)).resolves.toEqual({ visitorToken: 'vt-fresh' })
    expect(getToken).toHaveBeenLastCalledWith(true)
  })

  it('un rechazo del handshake (`unauthorized`) se reintenta con espera creciente y un tope', async () => {
    const { client, sockets } = setup()
    client.connect()
    const { socket } = sockets[0]
    socket.active = false
    for (let i = 0; i < VISITOR_SOCKET_MAX_MANUAL_RECONNECTS + 3; i += 1) {
      socket.fire('connect_error', new Error('unauthorized'))
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(socket.connect).toHaveBeenCalledTimes(VISITOR_SOCKET_MAX_MANUAL_RECONNECTS)
  })

  it('si no se consigue token (p. ej. 429 al renovar) no insiste con handshakes inválidos', async () => {
    const getToken = vi.fn(async (fresh: boolean) => {
      if (fresh) throw new Error('429')
      return 'vt-1'
    })
    const { client, sockets } = setup(getToken)
    client.connect()
    const { socket, auth } = sockets[0]
    socket.fire('disconnect', 'io server disconnect')
    await vi.advanceTimersByTimeAsync(VISITOR_SOCKET_RETRY_BASE_MS)
    await expect(handshakeToken(auth)).resolves.toEqual({})
    socket.active = false
    socket.fire('connect_error', new Error('unauthorized'))
    client.reconnectNow()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(socket.connect).toHaveBeenCalledTimes(1)

    // Con la sesión renovada por otra vía, refreshAuth vuelve a habilitarlo.
    client.refreshAuth()
    expect(socket.connect).toHaveBeenCalledTimes(2)
  })

  it('refreshAuth rehace el handshake del socket existente; whenConnected resuelve al conectar', async () => {
    const { client, sockets } = setup()
    client.connect()
    const { socket } = sockets[0]
    const waiting = client.whenConnected(1_500)
    socket.connected = true
    socket.fire('connect')
    await expect(waiting).resolves.toBe(true)
    client.refreshAuth()
    expect(socket.disconnect).toHaveBeenCalledTimes(1)
    expect(socket.connect).toHaveBeenCalledTimes(1)
  })

  it('whenConnected no rechaza: tras el plazo resuelve false', async () => {
    const { client } = setup()
    client.connect()
    const waiting = client.whenConnected(1_500)
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(waiting).resolves.toBe(false)
  })
})
