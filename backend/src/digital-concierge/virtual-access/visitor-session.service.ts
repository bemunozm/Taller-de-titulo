import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import {
  VISITOR_SESSION_THROTTLED_MESSAGE,
  VisitorSessionFailureLimiter,
} from './visitor-session-failure-limiter';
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
}

/** `randomBytes(16)` en base64url (22 caracteres): el único formato de `publicAccessToken`. */
const ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Apertura de la sesión de un visitante con el token impreso en el afiche.
 * Sin sesión humana ni hub: la protegen el rate limit por IP de la ruta y
 * `VisitorSessionFailureLimiter` (fallos por IP). Token desconocido,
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
  ): Promise<VisitorSessionResponse> {
    if (this.failureLimiter.isBlocked(clientIp)) {
      throw new HttpException(
        VISITOR_SESSION_THROTTLED_MESSAGE,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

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
      ? await this.condominiumName(organizationId)
      : null;

    if (!hub || !organizationId || !name) {
      this.failureLimiter.recordFailure(clientIp);
      this.logger.warn(
        'Sesión de visitante rechazada: acceso desconocido o deshabilitado',
      );
      throw new NotFoundException(VISITOR_ACCESS_UNAVAILABLE_MESSAGE);
    }

    const issued = this.tokens.issue({
      hubId: hub.hubId,
      organizationId,
      accessToken,
    });
    return {
      visitorToken: issued.token,
      expiresAt: issued.expiresAt.toISOString(),
      condominium: { name },
    };
  }

  /** Nombre público del condominio (better-auth `organization`); `null` si no existe. */
  private async condominiumName(
    organizationId: string,
  ): Promise<string | null> {
    const rows: unknown = await this.dataSource.query(
      `SELECT "name" FROM "organization" WHERE "id" = $1 LIMIT 1`,
      [organizationId],
    );
    const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
    if (typeof first !== 'object' || first === null) {
      return null;
    }
    const name = (first as { name?: unknown }).name;
    return typeof name === 'string' && name.trim().length > 0 ? name : null;
  }
}
