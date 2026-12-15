import {
  openVisitorSession,
  redeemVisitorCode,
  UnexpectedVisitorResponseError,
  type VisitorSession,
} from '@/api/VisitorAccessAPI'
import { ApiError } from '@/helpers/httpErrors'
import type { KioskQrRedeemResult } from '@/api/ConciergeAPI'

/** La sesión (20 min) se renueva al usarla si vence en menos que esto. */
export const SESSION_RENEW_MARGIN_MS = 60_000

/** El afiche ya no sirve: el servidor no distingue token desconocido, deshabilitado ni rotado (404). */
export class VisitorAccessGoneError extends Error {
  constructor() {
    super('El acceso por QR ya no está vigente.')
    this.name = 'VisitorAccessGoneError'
  }
}

export type VisitorFailureKind = 'offline' | 'rate-limited' | 'server' | 'session' | 'unexpected'

/** Un fallo ya clasificado: la UI elige el texto por `kind`, nunca muestra el error crudo. */
export class VisitorRequestError extends Error {
  readonly kind: VisitorFailureKind

  constructor(kind: VisitorFailureKind) {
    super(`visitor request failed: ${kind}`)
    this.name = 'VisitorRequestError'
    this.kind = kind
  }
}

export interface VisitorSessionDeps {
  /** Con `currentToken` (la sesión vigente) el servidor la renueva conservando la identidad del celular. */
  open: (accessToken: string, currentToken?: string) => Promise<VisitorSession>
  redeem: (visitorToken: string, code: string) => Promise<KioskQrRedeemResult>
  now: () => number
}

const DEFAULT_DEPS: VisitorSessionDeps = { open: openVisitorSession, redeem: redeemVisitorCode, now: () => Date.now() }

function statusOf(error: unknown): number | null {
  return error instanceof ApiError ? error.status : null
}

function classify(error: unknown): VisitorRequestError {
  if (error instanceof VisitorRequestError) return error
  if (error instanceof ApiError) {
    if (error.networkFailure) return new VisitorRequestError('offline')
    if (error.status === 429) return new VisitorRequestError('rate-limited')
    if (error.status === 401) return new VisitorRequestError('session')
    if (error.status !== null && error.status >= 500) return new VisitorRequestError('server')
  }
  if (error instanceof UnexpectedVisitorResponseError) return new VisitorRequestError('unexpected')
  return new VisitorRequestError('unexpected')
}

/**
 * Sesión de visitante en memoria (nada en localStorage ni sessionStorage: un refresco abre otra con el mismo
 * QR). Se renueva al usarla si vence pronto (presentando la vigente, así conserva la identidad del celular: una
 * llamada en curso y su socket siguen siendo suyos) y, ante un 401, se reabre UNA vez y se reintenta la
 * operación una sola vez; sin bucles. Un 404 al abrir deja el cliente en "sin vigencia" y no se vuelve a intentar.
 */
export class VisitorSessionClient {
  private session: { token: string; expiresAtMs: number; condominiumName: string } | null = null
  private opening: Promise<VisitorSession> | null = null
  private gone = false

  private readonly accessToken: string
  private readonly deps: VisitorSessionDeps

  constructor(accessToken: string, deps: VisitorSessionDeps = DEFAULT_DEPS) {
    this.accessToken = accessToken
    this.deps = deps
  }

  /**
   * Sesión vigente; abre una si no hay o le queda menos de `minRemainingMs` (antes de una llamada se pide un
   * margen mayor: la llamada completa debe caber). Llamadas simultáneas comparten una sola apertura.
   */
  ensureSession(minRemainingMs: number = SESSION_RENEW_MARGIN_MS): Promise<VisitorSession> {
    if (this.gone) return Promise.reject(new VisitorAccessGoneError())
    const current = this.session
    if (current && current.expiresAtMs - minRemainingMs > this.deps.now()) {
      return Promise.resolve({
        visitorToken: current.token,
        expiresAt: new Date(current.expiresAtMs).toISOString(),
        condominium: { name: current.condominiumName },
      })
    }
    if (this.opening) return this.opening
    // Una sesión aún vigente se presenta para renovarla con la misma identidad; vencida, se abre una nueva.
    const renewable = current && current.expiresAtMs > this.deps.now() ? current.token : null
    const request = renewable === null ? this.deps.open(this.accessToken) : this.deps.open(this.accessToken, renewable)
    const opening = request
      .then((session) => {
        this.session = {
          token: session.visitorToken,
          expiresAtMs: Date.parse(session.expiresAt),
          condominiumName: session.condominium.name,
        }
        return session
      })
      .catch((error: unknown) => {
        this.session = null
        const status = statusOf(error)
        if (status === 404 || status === 400) {
          this.gone = true
          throw new VisitorAccessGoneError()
        }
        throw classify(error)
      })
      .finally(() => {
        this.opening = null
      })
    this.opening = opening
    return opening
  }

  /** Renueva ya la sesión (misma identidad si la vigente aún sirve), sin esperar a que esté por vencer. */
  renew(): Promise<VisitorSession> {
    return this.ensureSession(Number.POSITIVE_INFINITY)
  }

  /** La sesión en memoria, sin abrir ni renovar nada (para un cierre síncrono, p. ej. `pagehide`). */
  peekSession(): { visitorToken: string; expiresAtMs: number } | null {
    return this.session ? { visitorToken: this.session.token, expiresAtMs: this.session.expiresAtMs } : null
  }

  /**
   * Ejecuta una operación con la sesión del visitante. Ante un 401 (sesión vencida o afiche rotado) reabre la
   * sesión UNA vez y reintenta una sola vez. Los errores de la operación salen tal cual; los de abrir la
   * sesión, como `VisitorAccessGoneError` o `VisitorRequestError`.
   */
  async request<T>(run: (visitorToken: string) => Promise<T>): Promise<T> {
    let retried = false
    for (;;) {
      const session = await this.ensureSession()
      try {
        return await run(session.visitorToken)
      } catch (error) {
        if (statusOf(error) === 401 && !retried) {
          retried = true
          this.session = null
          continue
        }
        throw error
      }
    }
  }

  /**
   * Canjea el código. Lanza `VisitorAccessGoneError` si el afiche ya no sirve, o `VisitorRequestError` con el
   * tipo de fallo; un resultado del servidor (permitido o denegado) sale como valor.
   */
  async redeem(code: string): Promise<KioskQrRedeemResult> {
    try {
      return await this.request((visitorToken) => this.deps.redeem(visitorToken, code))
    } catch (error) {
      if (error instanceof VisitorAccessGoneError) throw error
      throw classify(error)
    }
  }

  /** Suelta la sesión de memoria. */
  dispose(): void {
    this.session = null
  }
}
