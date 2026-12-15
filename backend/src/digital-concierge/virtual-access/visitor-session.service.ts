import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { timingSafeEqual } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import {
  VISITOR_SESSION_THROTTLED_MESSAGE,
  VisitorSessionFailureLimiter,
} from './visitor-session-failure-limiter';
import { findCondominiumName } from './condominium-name';
import { VisitorSessionTokens } from './visitor-session-tokens';

/** 404 único: token desconocido, deshabilitado, rotado o mal formado (no se distingue la causa). */
export const VISITOR_ACCESS_UNAVAILABLE_MESSAGE =
  'Este acceso no está disponible. Pide ayuda en la portería.';

/** Respuesta de `POST /concierge/visitor/sessions`. */
export interface VisitorSessionResponse {
  visitorToken: string;
  /** ISO 8601. */
  expiresAt: string;
  condominium: { name: string };
  /**
   * `true` when a still-valid `X-Visitor-Token` of this same access was
   * presented and the new session keeps its `visitorId` (an ongoing call and
   * the `/visitor` socket room stay reachable).
   */
  renewed: boolean;
}

/** `randomBytes(16)` en base64url (22 caracteres): el único formato de `publicAccessToken`. */
const ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Apertura de la sesión de un visitante con el token impreso en el afiche.
 * Sin sesión humana ni hub: la protegen el rate limit por IP de la ruta y
 * `VisitorSessionFailureLimiter` (fallos por IP, que solo bloquea los intentos
 * con un token desconocido: el token válido siempre pasa). Token desconocido,
 * deshabilitado o mal formado -> el MISMO 404 (sin oráculo); el motivo real
 * solo va al log (sin el token).
 */
@Injectable()
export class VisitorSessionService {
  private readonly logger = new Logger(VisitorSessionService.name);

  constructor(
    @InjectRepository(Hub) private readonly hubRepository: Repository<Hub>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: VisitorSessionTokens,
    private readonly failureLimiter: VisitorSessionFailureLimiter,
  ) {}

  async open(
    accessToken: string,
    clientIp: string | undefined,
    currentToken?: string,
  ): Promise<VisitorSessionResponse> {
    const hub = ACCESS_TOKEN_PATTERN.test(accessToken)
      ? await this.hubRepository.findOne({
          where: {
            publicAccessToken: accessToken,
            type: HubType.VIRTUAL_KIOSK,
            active: true,
          },
        })
      : null;
    const organizationId = hub?.organizationId ?? null;
    const name = organizationId
      ? await findCondominiumName(this.dataSource, organizationId)
      : null;

    if (!hub || !organizationId || !name) {
      // The failure block applies ONLY to unknown tokens, and only after the
      // lookup: whoever brings the valid access token is never locked out by
      // the garbage other clients sent from the same public IP (CGNAT). The
      // token is 128 bits, so letting hits through weakens nothing.
      if (this.failureLimiter.isBlocked(clientIp)) {
        throw new HttpException(
          VISITOR_SESSION_THROTTLED_MESSAGE,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      this.failureLimiter.recordFailure(clientIp);
      this.logger.warn(
        'Sesión de visitante rechazada: acceso desconocido o deshabilitado',
      );
      throw new NotFoundException(VISITOR_ACCESS_UNAVAILABLE_MESSAGE);
    }

    const visitorId = this.renewableVisitorId(
      currentToken,
      hub.hubId,
      organizationId,
      accessToken,
    );
    const issued = this.tokens.issue({
      hubId: hub.hubId,
      organizationId,
      accessToken,
      visitorId,
    });
    return {
      visitorToken: issued.token,
      expiresAt: issued.expiresAt.toISOString(),
      condominium: { name },
      renewed: visitorId !== undefined,
    };
  }

  /**
   * Renewal: the `visitorId` of the presented token, only if this server signed
   * it, it has not expired, and it belongs to this same hub, condominium and
   * CURRENT access token (fingerprint). Anything else silently opens a fresh
   * session with a new id: the client never picks a `visitorId` in clear and
   * the answer does not reveal why the token was not accepted.
   */
  private renewableVisitorId(
    currentToken: string | undefined,
    hubId: string,
    organizationId: string,
    accessToken: string,
  ): string | undefined {
    if (!currentToken) {
      return undefined;
    }
    const claims = this.tokens.verify(currentToken);
    if (
      !claims ||
      claims.hubId !== hubId ||
      claims.organizationId !== organizationId
    ) {
      return undefined;
    }
    const expected = Buffer.from(
      this.tokens.fingerprintOf(accessToken),
      'utf8',
    );
    const presented = Buffer.from(claims.tokenFingerprint, 'utf8');
    if (
      expected.length !== presented.length ||
      !timingSafeEqual(expected, presented)
    ) {
      return undefined;
    }
    return claims.visitorId;
  }
}
