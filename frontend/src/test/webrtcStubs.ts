import { vi } from 'vitest'

type TrackListener = (event: { streams: ReadonlyArray<unknown> }) => void

/**
 * `RTCPeerConnection` simulada: negocia al instante y deja al test decidir
 * cuándo "conecta" o "se cae" con `setConnectionState`. No usa `vi.fn` porque
 * `restoreMocks` vacía las implementaciones entre pruebas.
 */
export class FakePeerConnection {
  static instances: FakePeerConnection[] = []

  connectionState: RTCPeerConnectionState = 'new'
  iceGatheringState: RTCIceGatheringState = 'complete'
  localDescription: { sdp: string } = { sdp: 'offer-sdp' }
  ontrack: TrackListener | null = null
  onconnectionstatechange: (() => void) | null = null
  closed = false
  remoteAnswer: string | null = null

  constructor() {
    FakePeerConnection.instances.push(this)
  }

  addTransceiver(): void {}

  async createOffer(): Promise<{ type: 'offer'; sdp: string }> {
    return { type: 'offer', sdp: 'offer-sdp' }
  }

  async setLocalDescription(): Promise<void> {}

  async setRemoteDescription(description: { sdp?: string }): Promise<void> {
    this.remoteAnswer = description.sdp ?? null
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  close(): void {
    this.closed = true
  }

  setConnectionState(state: RTCPeerConnectionState): void {
    this.connectionState = state
    this.onconnectionstatechange?.()
  }

  static reset(): void {
    FakePeerConnection.instances = []
  }

  static get last(): FakePeerConnection {
    const instance = FakePeerConnection.instances[FakePeerConnection.instances.length - 1]
    if (!instance) throw new Error('No RTCPeerConnection was created')
    return instance
  }
}

/** `IntersectionObserver` controlable: el test decide cuándo el elemento entra o sale de pantalla. */
export class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []

  readonly root = null
  readonly rootMargin = ''
  readonly thresholds: ReadonlyArray<number> = []
  disconnected = false
  private readonly callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    FakeIntersectionObserver.instances.push(this)
  }

  observe(): void {}
  unobserve(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }

  disconnect(): void {
    this.disconnected = true
  }

  emit(isIntersecting: boolean): void {
    this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }

  static reset(): void {
    FakeIntersectionObserver.instances = []
  }

  static emitToAll(isIntersecting: boolean): void {
    FakeIntersectionObserver.instances.filter((observer) => !observer.disconnected).forEach((observer) => observer.emit(isIntersecting))
  }
}

export function installWebRtcStubs(): void {
  FakePeerConnection.reset()
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
}
