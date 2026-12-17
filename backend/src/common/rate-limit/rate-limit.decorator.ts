import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  DEFAULT_THROTTLER_NAME,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicyName,
} from './rate-limit.policies';
import {
  RATE_LIMIT_MESSAGE_KEY,
  RATE_LIMIT_VISITOR_ERROR_KEY,
  RATE_LIMIT_VISITOR_SCOPE_KEY,
  type RateLimitVisitorScope,
  type RateLimitVisitorError,
  VigiliaThrottlerGuard,
} from './vigilia-throttler.guard';

/**
 * Aplica una política de `RATE_LIMIT_POLICIES` a un handler (Fase 4 · P4.B,
 * D9): `VigiliaThrottlerGuard` + el límite de la política sobre el throttler
 * `default`.
 *
 * Va a nivel de MÉTODO y, si el método tiene su propio
 * `@UseGuards(AuthGuard)`, ARRIBA de ese decorador: los decoradores se
 * evalúan de abajo hacia arriba y `UseGuards` agrega al final, así el
 * throttler queda después de la autenticación y cuenta por usuario o hub en
 * vez de por IP.
 */
export function RateLimit(
  policy: RateLimitPolicyName,
  options: {
    message?: string;
    /** 429 body for visitor sessions (virtual kiosk): same `code` as the route's other limits. */
    visitorError?: RateLimitVisitorError;
    /**
     * How a VISITOR session (virtual kiosk) is counted on this route: by IP
     * (default) or by `visitorId` + the route's `:sessionId` (`'session'`,
     * for routes of one call where many phones may share an IP behind CGNAT).
     */
    visitorScope?: RateLimitVisitorScope;
  } = {},
): MethodDecorator & ClassDecorator {
  const { limit, ttl } = RATE_LIMIT_POLICIES[policy];
  return applyDecorators(
    UseGuards(VigiliaThrottlerGuard),
    Throttle({ [DEFAULT_THROTTLER_NAME]: { limit, ttl } }),
    // Mensaje propio del 429 (p. ej. en español); sin él, el del throttler.
    ...(options.message !== undefined
      ? [SetMetadata(RATE_LIMIT_MESSAGE_KEY, options.message)]
      : []),
    ...(options.visitorError !== undefined
      ? [SetMetadata(RATE_LIMIT_VISITOR_ERROR_KEY, options.visitorError)]
      : []),
    ...(options.visitorScope !== undefined
      ? [SetMetadata(RATE_LIMIT_VISITOR_SCOPE_KEY, options.visitorScope)]
      : []),
  );
}
