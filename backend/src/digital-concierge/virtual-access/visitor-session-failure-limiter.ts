import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  clientIpKey,
  SlidingWindowCounter,
} from '../../hub/hub-auth-failure-limiter';

/** Tokens de acceso desconocidos admitidos por IP (o /64) dentro de la ventana. */
export const VISITOR_SESSION_MAX_FAILURES_PER_IP = 20;

/** Ventana deslizante de los fallos (10 minutos). */
export const VISITOR_SESSION_FAILURE_WINDOW_MS = 10 * 60_000;

/** Tope de IPs con fallos en memoria; al superarlo se descarta la más antigua. */
export const VISITOR_SESSION_MAX_TRACKED_IPS = 10_000;

const CLEANUP_INTERVAL_MS = 60_000;

/** Mensaje del 429 (sin detalle del motivo). */
export const VISITOR_SESSION_THROTTLED_MESSAGE =
  'Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.';

/**
 * Límite de fallos al abrir una sesión de visitante con un token de acceso
 * desconocido o deshabilitado (`POST /concierge/visitor/sessions`), por IP.
 * Imita a `HubAuthFailureLimiter` (misma `clientIpKey`: IPv4 tal cual, IPv6 por
 * /64; misma IP que Express resuelve con `TRUST_PROXY`). El token es de 128
 * bits, así que esto no protege contra adivinarlo: frena el sondeo y acota la
 * memoria. Un acierto NO perdona fallos (si no, quien tenga un token válido
 * podría intercalarlo para no bloquearse).
 *
 * Todo en memoria del proceso (una sola instancia del backend), con tope de
 * claves y purga periódica.
 */
@Injectable()
export class VisitorSessionFailureLimiter implements OnModuleDestroy {
  private readonly failures = new SlidingWindowCounter(
    VISITOR_SESSION_FAILURE_WINDOW_MS,
    VISITOR_SESSION_MAX_FAILURES_PER_IP,
    VISITOR_SESSION_MAX_TRACKED_IPS,
  );
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      this.failures.purge(Date.now());
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
  }

  isBlocked(ip: string | undefined, now: number = Date.now()): boolean {
    return (
      this.failures.count(clientIpKey(ip), now) >=
      VISITOR_SESSION_MAX_FAILURES_PER_IP
    );
  }

  recordFailure(ip: string | undefined, now: number = Date.now()): void {
    this.failures.add(clientIpKey(ip), now);
  }

  /** Claves en memoria (diagnóstico y tests). */
  size(): number {
    return this.failures.size();
  }
}
