import {
  applyDecorators,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import type { ThrottlerRequest } from '@nestjs/throttler';
import { clientIpKey } from '../../hub/hub-auth-failure-limiter';
import {
  RATE_LIMIT_POLICIES,
  type RateLimitPolicyName,
} from './rate-limit.policies';
import { VigiliaThrottlerGuard } from './vigilia-throttler.guard';

/** Metadata: the policy a route applies ONLY to visitor sessions. */
export const VISITOR_RATE_LIMIT_KEY = 'vigilia:visitor-rate-limit';

export interface VisitorRateLimitOptions {
  /** Message of the 429 (Spanish, shown to the visitor). */
  message: string;
  /** `code` of the 429 body, so the frontend can tell it apart. */
  code?: string;
}

interface VisitorRateLimitMetadata extends VisitorRateLimitOptions {
  policy: RateLimitPolicyName;
}

function readProperty(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) {
    return undefined;
  }
  return (obj as Record<string, unknown>)[key];
}

function hasVisitorSession(req: unknown): boolean {
  const visitorId = readProperty(readProperty(req, 'visitor'), 'visitorId');
  return typeof visitorId === 'string' && visitorId.length > 0;
}

/** `ip:<IPv4 | IPv6 /64>` of the request (`req.ip` honors `TRUST_PROXY`). */
export function visitorRateLimitTracker(req: unknown): string {
  const ip = readProperty(req, 'ip');
  return `ip:${clientIpKey(typeof ip === 'string' ? ip : undefined)}`;
}

/**
 * Second throttler of a route that both a device and a visitor's phone can
 * call: it counts ONLY requests with a visitor session (`req.visitor`), with
 * its own policy and its own counter, by client IP (IPv6 by /64, so rotating
 * addresses inside a prefix does not help). The route keeps its regular
 * `@RateLimit` for everyone else.
 */
@Injectable()
export class VisitorThrottlerGuard extends VigiliaThrottlerGuard {
  protected shouldSkip(context: ExecutionContext): Promise<boolean> {
    const { req } = this.getRequestResponse(context);
    return Promise.resolve(
      !hasVisitorSession(req) || this.metadataOf(context) === undefined,
    );
  }

  protected handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const metadata = this.metadataOf(requestProps.context);
    if (!metadata) {
      return Promise.resolve(true);
    }
    const { limit, ttl } = RATE_LIMIT_POLICIES[metadata.policy];
    return super.handleRequest({
      ...requestProps,
      limit,
      ttl,
      blockDuration: ttl,
      getTracker: (req) => visitorRateLimitTracker(req),
      // Own counter: never shared with the route's regular `@RateLimit`.
      generateKey: (context, tracker, name) =>
        this.generateKey(context, `visitor:${tracker}`, name),
    });
  }

  protected throwThrottlingException(context: ExecutionContext): Promise<void> {
    const metadata = this.metadataOf(context);
    return Promise.reject(
      new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: metadata?.message ?? 'Too Many Requests',
          ...(metadata?.code ? { code: metadata.code } : {}),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );
  }

  private metadataOf(
    context: ExecutionContext,
  ): VisitorRateLimitMetadata | undefined {
    return this.reflector.get<VisitorRateLimitMetadata | undefined>(
      VISITOR_RATE_LIMIT_KEY,
      context.getHandler(),
    );
  }
}

/**
 * Applies `policy` to the visitor sessions of a handler (see
 * `VisitorThrottlerGuard`). Place it BELOW `@RateLimit` on the method:
 * decorators run bottom-up and `UseGuards` appends, so this guard runs before
 * the regular throttler, which stays the last guard of the method.
 */
export function VisitorRateLimit(
  policy: RateLimitPolicyName,
  options: VisitorRateLimitOptions,
): MethodDecorator {
  const metadata: VisitorRateLimitMetadata = { policy, ...options };
  return applyDecorators(
    UseGuards(VisitorThrottlerGuard),
    SetMetadata(VISITOR_RATE_LIMIT_KEY, metadata),
  );
}
