import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'http';
import { Repository } from 'typeorm';
import type { TenantContext } from '../../common/tenant/tenant-context.types';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import type { AuthenticatedHub } from '../../hub/guards/hub-auth.guard';
import { ALLOW_VISITOR_SESSIONS_KEY } from './allow-visitor-sessions.decorator';
import {
  VISITOR_TOKEN_HEADER,
  VisitorSessionTokens,
} from './visitor-session-tokens';
import {
  VISITOR_SESSION_THROTTLED_MESSAGE,
  VisitorSessionFailureLimiter,
} from './visitor-session-failure-limiter';
import {
  type VirtualHubState,
  VirtualHubStateCache,
} from './virtual-hub-state-cache';

/** 401 único: firma inválida, vencida, kiosco deshabilitado, token rotado... (el motivo va al log). */
export const VISITOR_UNAUTHORIZED_MESSAGE =
  'La sesión del visitante no es válida o ya venció';

/** Verified visitor session: what the HTTP guard and the `/visitor` socket handshake share. */
export interface VisitorIdentity {
  hubId: string;
  organizationId: string;
  visitorId: string;
  /** Token expiry, epoch milliseconds. */
  expiresAt: number;
}

/** Identidad de la sesión de visitante que el guard deja en `request.visitor`. */
export interface AuthenticatedVisitor {
  /** Identifica ESTE celular/sesión (aleatorio). Llave de "una llamada activa por celular" y, con el hub, del dueño de una llamada de voz. */
  visitorId: string;
}

interface VisitorRequest {
  headers?: IncomingHttpHeaders;
  ip?: string;
  socket?: { remoteAddress?: string };
  hub?: AuthenticatedHub;
  tenantContext?: TenantContext;
  visitor?: AuthenticatedVisitor;
}

function sameFingerprint(a: string | null, b: string): boolean {
  if (a === null) {
    return false;
  }
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Guard de la sesión de visitante (kiosco virtual). Lee el token del header
 * `X-Visitor-Token` (NO de `Authorization`: así el `AuthGuard` humano y
 * better-auth nunca lo interpretan) y en CADA request:
 *  1. verifica firma y vencimiento (`VisitorSessionTokens`);
 *  2. confirma que el hub sigue activo, sigue siendo `virtual-kiosk`, sigue en
 *     esa organización y que la huella del token coincide con el
 *     `publicAccessToken` VIGENTE (rotar o deshabilitar corta al instante; el
 *     estado sale de `VirtualHubStateCache`, con invalidación explícita);
 *  3. DENEGAR POR DEFECTO: solo las rutas marcadas con
 *     `@AllowVisitorSessions()` admiten la sesión; las demás responden 403
 *     (patrón de `@AllowAccessModules()`).
 *
 * Puebla `request.hub` (`type: 'virtual-kiosk'`), `request.tenantContext`
 * (igual que `HubAuthGuard`, así el resto del pipeline por tenant funciona) y
 * `request.visitor`.
 */
@Injectable()
export class VisitorSessionGuard implements CanActivate {
  private readonly logger = new Logger(VisitorSessionGuard.name);

  constructor(
    @InjectRepository(Hub)
    private readonly hubRepository: Repository<Hub>,
    private readonly tokens: VisitorSessionTokens,
    private readonly stateCache: VirtualHubStateCache,
    private readonly reflector: Reflector,
    private readonly failureLimiter: VisitorSessionFailureLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<VisitorRequest>();

    const raw = request.headers?.[VISITOR_TOKEN_HEADER];
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new UnauthorizedException(VISITOR_UNAUTHORIZED_MESSAGE);
    }

    const identity = await this.authenticate(raw);
    if (!identity) {
      this.countFailure(request);
      throw new UnauthorizedException(VISITOR_UNAUTHORIZED_MESSAGE);
    }

    this.assertRouteAllowed(context);

    request.hub = {
      hubId: identity.hubId,
      type: HubType.VIRTUAL_KIOSK,
      organizationId: identity.organizationId,
    };
    request.tenantContext = {
      organizationId: identity.organizationId,
      isSuperAdmin: false,
    };
    request.visitor = { visitorId: identity.visitorId };
    return true;
  }

  /**
   * Steps 1 and 2 above for a raw token: signature and expiry, then the hub is
   * still active, still a `virtual-kiosk`, still in that organization and the
   * fingerprint matches the CURRENT access token. The ONLY verification of a
   * visitor session: the `/visitor` socket handshake calls this same method.
   *
   * @returns the identity, or `null` on any rejection (the reason is logged).
   */
  async authenticate(raw: string): Promise<VisitorIdentity | null> {
    const claims = this.tokens.verify(raw);
    if (!claims) {
      return null;
    }

    const state = await this.loadState(claims.hubId);
    const rejection = this.rejectionReason(
      state,
      claims.organizationId,
      claims.tokenFingerprint,
    );
    if (rejection) {
      // `debug`: a signed token of a rotated poster would otherwise write one
      // line per request with no cap.
      this.logger.debug(
        `Sesión de visitante rechazada (hubId=${claims.hubId}, motivo=${rejection})`,
      );
      return null;
    }
    return {
      hubId: claims.hubId,
      organizationId: claims.organizationId,
      visitorId: claims.visitorId,
      expiresAt: claims.exp * 1000,
    };
  }

  /**
   * An invalid visitor token over HTTP counts as a failure of its client IP
   * (same limiter of the session opening). An IP over the limit gets 429
   * instead of 401 until its window slides. This runs only AFTER the token
   * failed verification: a valid session is never blocked by the failures of
   * other clients behind the same public IP.
   */
  private countFailure(request: VisitorRequest): void {
    const ip = request.ip ?? request.socket?.remoteAddress;
    if (this.failureLimiter.isBlocked(ip)) {
      throw new HttpException(
        VISITOR_SESSION_THROTTLED_MESSAGE,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.failureLimiter.recordFailure(ip);
  }

  private rejectionReason(
    state: VirtualHubState | null,
    organizationId: string,
    fingerprint: string,
  ): string | null {
    if (!state) {
      return 'hub_not_found';
    }
    if (state.type !== HubType.VIRTUAL_KIOSK) {
      return 'not_a_virtual_kiosk';
    }
    if (!state.active) {
      return 'disabled';
    }
    if (state.organizationId !== organizationId) {
      return 'organization_changed';
    }
    if (!sameFingerprint(state.fingerprint, fingerprint)) {
      return 'access_token_rotated';
    }
    return null;
  }

  private async loadState(hubId: string): Promise<VirtualHubState | null> {
    const cached = this.stateCache.get(hubId);
    if (cached !== undefined) {
      return cached;
    }
    const generation = this.stateCache.generation(hubId);
    const hub = await this.hubRepository.findOne({ where: { hubId } });
    const state: VirtualHubState | null = hub
      ? {
          active: hub.active,
          type: hub.type,
          organizationId: hub.organizationId,
          fingerprint: hub.publicAccessToken
            ? this.tokens.fingerprintOf(hub.publicAccessToken)
            : null,
        }
      : null;
    this.stateCache.set(hubId, state, generation);
    return state;
  }

  private assertRouteAllowed(context: ExecutionContext): void {
    const allowed = this.reflector.get<boolean | undefined>(
      ALLOW_VISITOR_SESSIONS_KEY,
      context.getHandler(),
    );
    if (allowed === true) {
      return;
    }
    throw new ForbiddenException(
      'La sesión de un visitante no sirve en esta ruta',
    );
  }
}
