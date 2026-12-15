import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';

/** Clave del metadato con el mensaje propio del 429 de una ruta (ver `@RateLimit`). */
export const RATE_LIMIT_MESSAGE_KEY = 'vigilia:rate-limit-message';

/** Lee `obj[key]` si `obj` es un objeto. */
function readProperty(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) {
    return undefined;
  }
  return (obj as Record<string, unknown>)[key];
}

function readNonEmptyString(obj: unknown, key: string): string | undefined {
  const value = readProperty(obj, key);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Identidad que cuenta para el rate limit (Fase 4 · P4.B, D9), en orden:
 *  0. `ip:<req.ip>` si la request trae una sesión de visitante (`req.visitor`).
 *  1. `hub:<hubId>` si la request trae un dispositivo autenticado (`req.hub`).
 *  2. `user:<id>` si trae una sesión humana (`req.user`).
 *  3. `key:<keyId>` si trae una API key de servicio verificada
 *     (`req.serviceKey`, la puebla `ServiceApiKeyGuard`): los workers.
 *  4. `ip:<req.ip>` en cualquier otro caso (rutas públicas). `req.ip` respeta
 *     `TRUST_PROXY` (main.ts).
 */
export function rateLimitTracker(req: unknown): string {
  // Sesión de visitante (kiosco virtual): todos los celulares comparten el
  // `hubId` del condominio, así que el contador va por IP; si no, un atacante
  // agotaría el límite de todos. `req.ip` respeta `TRUST_PROXY`.
  if (readNonEmptyString(readProperty(req, 'visitor'), 'visitorId')) {
    return `ip:${readNonEmptyString(req, 'ip') ?? 'unknown'}`;
  }
  const hubId = readNonEmptyString(readProperty(req, 'hub'), 'hubId');
  if (hubId) {
    return `hub:${hubId}`;
  }
  const userId = readNonEmptyString(readProperty(req, 'user'), 'id');
  if (userId) {
    return `user:${userId}`;
  }
  const keyId = readNonEmptyString(readProperty(req, 'serviceKey'), 'keyId');
  if (keyId) {
    return `key:${keyId}`;
  }
  return `ip:${readNonEmptyString(req, 'ip') ?? 'unknown'}`;
}

/**
 * `ThrottlerGuard` con contador por hub, usuario o IP (Fase 4 · P4.B, D9).
 * Se aplica por método con `@RateLimit`, así corre DESPUÉS de los guards de
 * autenticación de la clase y ya conoce `req.hub`/`req.user`. La clave final
 * también incluye la clase y el método (`generateKey` de la librería): cada
 * ruta tiene su propio contador.
 */
@Injectable()
export class VigiliaThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, unknown>): Promise<string> {
    return Promise.resolve(rateLimitTracker(req));
  }

  /** Mensaje propio de la ruta (`@RateLimit(policy, { message })`) o el del throttler. */
  protected async getErrorMessage(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<string> {
    const custom = this.reflector.getAllAndOverride<string | undefined>(
      RATE_LIMIT_MESSAGE_KEY,
      [context.getHandler(), context.getClass()],
    );
    return typeof custom === 'string' && custom.length > 0
      ? custom
      : await super.getErrorMessage(context, detail);
  }
}
