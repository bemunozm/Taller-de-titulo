import {
  openVisitorSession,
  redeemVisitorCode,
  UnexpectedVisitorResponseError,
  type VisitorSession,
} from '@/api/VisitorAccessAPI'
import { ApiError } from '@/helpers/httpErrors'
import type { KioskQrRedeemResult } from '@/api/ConciergeAPI'

/** Se abre una sesión nueva si la vigente vence en menos que esto (la sesión dura 20 min y no se renueva). */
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
  open: (accessToken: string) => Promise<VisitorSession>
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
 * QR). Se renueva al usarla si vence pronto y, ante un 401, se reabre UNA vez y se reintenta el canje una
 * sola vez; sin bucles. Un 404 al abrir deja el cliente en "sin vigencia" y no se vuelve a intentar.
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

  /** Sesión vigente; abre una si no hay o vence pronto. Llamadas simultáneas comparten una sola apertura. */
  ensureSession(): Promise<VisitorSession> {
    if (this.gone) return Promise.reject(new VisitorAccessGoneError())
    const current = this.session
    if (current && current.expiresAtMs - SESSION_RENEW_MARGIN_MS > this.deps.now()) {
      return Promise.resolve({
        visitorToken: current.token,
        expiresAt: new Date(current.expiresAtMs).toISOString(),
        condominium: { name: current.condominiumName },
      })
    }
    if (this.opening) return this.opening
    const opening = this.deps
      .open(this.accessToken)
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

  /**
   * Canjea el código. Lanza `VisitorAccessGoneError` si el afiche ya no sirve, o `VisitorRequestError` con el
   * tipo de fallo; un resultado del servidor (permitido o denegado) sale como valor.
   */
  async redeem(code: string): Promise<KioskQrRedeemResult> {
    let retried = false
    for (;;) {
      const session = await this.ensureSession()
      try {
        return await this.deps.redeem(session.visitorToken, code)
      } catch (error) {
        if (statusOf(error) === 401 && !retried) {
          retried = true
          this.session = null
          continue
        }
        throw classify(error)
      }
    }
  }

  /** Suelta la sesión de memoria. */
  dispose(): void {
    this.session = null
  }
}
