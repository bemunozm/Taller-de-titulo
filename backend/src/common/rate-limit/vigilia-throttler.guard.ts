import {
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import { clientIpKey } from '../../hub/hub-auth-failure-limiter';

/** Clave del metadato con el mensaje propio del 429 de una ruta (ver `@RateLimit`). */
export const RATE_LIMIT_MESSAGE_KEY = 'vigilia:rate-limit-message';

/**
 * Metadata: error body of the 429 a route answers to a VISITOR session
 * (virtual kiosk), so the client sees one single response for every limit of
 * that route (see `@RateLimit(policy, { visitorError })`).
 */
export const RATE_LIMIT_VISITOR_ERROR_KEY = 'vigilia:rate-limit-visitor-error';

export interface RateLimitVisitorError {
  message: string;
  code: string;
}

/**
 * Metadata: how a VISITOR session is counted on a route (see
 * `@RateLimit(policy, { visitorScope })`). `'ip'` (default) or `'session'`:
 * `visitorId` + `:sessionId` of the route.
 */
export const RATE_LIMIT_VISITOR_SCOPE_KEY = 'vigilia:rate-limit-visitor-scope';

export type RateLimitVisitorScope = 'ip' | 'session';

/** Longest `:sessionId` kept in a tracker key (UUIDs are 36). */
const MAX_TRACKER_SESSION_ID_LENGTH = 64;

/** `ip:<key>`: IPv4 as is (mapped form included), IPv6 by /64, like every IP limiter. */
function ipTracker(req: unknown): string {
  return `ip:${clientIpKey(readNonEmptyString(req, 'ip'))}`;
}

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
 *  0. `ip:<req.ip>` si la request trae una sesión de visitante (`req.visitor`);
 *     en rutas con `visitorScope: 'session'`,
 *     `visitor:<visitorId>:session:<:sessionId>`.
 *  1. `hub:<hubId>` si la request trae un dispositivo autenticado (`req.hub`).
 *  2. `user:<id>` si trae una sesión humana (`req.user`).
 *  3. `key:<keyId>` si trae una API key de servicio verificada
 *     (`req.serviceKey`, la puebla `ServiceApiKeyGuard`): los workers.
 *  4. `ip:<req.ip>` en cualquier otro caso (rutas públicas). `req.ip` respeta
 *     `TRUST_PROXY` (main.ts).
 * La IP se normaliza con `clientIpKey`, igual que el resto de los limitadores:
 * IPv4 tal cual (también la mapeada en IPv6) e IPv6 por /64, para que rotar
 * direcciones dentro de un prefijo no dé un contador nuevo.
 */
export function rateLimitTracker(
  req: unknown,
  visitorScope: RateLimitVisitorScope = 'ip',
): string {
  // Sesión de visitante (kiosco virtual): todos los celulares comparten el
  // `hubId` del condominio, así que el contador va por IP; si no, un atacante
  // agotaría el límite de todos. `req.ip` respeta `TRUST_PROXY`.
  const visitorId = readNonEmptyString(
    readProperty(req, 'visitor'),
    'visitorId',
  );
  if (visitorId) {
    // Rutas de UNA llamada (llamada directa): por celular y sesión, no por IP
    // (varios celulares detrás del mismo CGNAT no se quitan el cupo). El
    // `visitorId` lo firma el backend. Ojo: la sesión de la ruta se autoriza
    // DESPUÉS (en el handler), así que un id de sesión ajeno da otro contador,
    // pero esa request termina en 403/404 sin tocar MediaMTX.
    const sessionId = readNonEmptyString(
      readProperty(req, 'params'),
      'sessionId',
    );
    if (visitorScope === 'session' && sessionId) {
      return `visitor:${visitorId}:session:${sessionId.slice(0, MAX_TRACKER_SESSION_ID_LENGTH)}`;
    }
    return ipTracker(req);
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
  return ipTracker(req);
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
  protected getTracker(
    req: Record<string, unknown>,
    context?: ExecutionContext,
  ): Promise<string> {
    const visitorScope = context
      ? this.reflector.get<RateLimitVisitorScope | undefined>(
          RATE_LIMIT_VISITOR_SCOPE_KEY,
          context.getHandler(),
        )
      : undefined;
    return Promise.resolve(rateLimitTracker(req, visitorScope));
  }

  /**
   * A visitor session over the limit of a route that declares `visitorError`
   * gets that body (`{ statusCode, message, code }`); everyone else, the
   * regular throttler exception.
   */
  protected async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const visitorError = this.reflector.get<RateLimitVisitorError | undefined>(
      RATE_LIMIT_VISITOR_ERROR_KEY,
      context.getHandler(),
    );
    const { req } = this.getRequestResponse(context);
    if (
      visitorError &&
      readNonEmptyString(readProperty(req, 'visitor'), 'visitorId')
    ) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: visitorError.message,
          code: visitorError.code,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await super.throwThrottlingException(context, detail);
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
