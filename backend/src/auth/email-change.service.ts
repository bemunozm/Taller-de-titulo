import { createHash, randomBytes } from 'crypto';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { APIError as BetterAuthAPIError } from 'better-auth/api';
import { DataSource, EntityManager } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { maskEmailForNotice } from '../mail/templates/format';
import { scrubPiiInText } from '../common/privacy/pii-mask';
import { isUniqueViolation } from '../common/utils/unique-violation.util';
import { firstNumber, rowsOf, type SqlRow } from '../privacy/sql-rows';
import { UsersService } from '../users/users.service';
import { RequestEmailChangeDto } from './dto/request-email-change.dto';
import {
  EMAIL_CHANGE_REQUEST_ATTEMPTS,
  WRONG_PASSWORD_ATTEMPTS,
} from './account-attempts.constants';
import { AccountAttemptsService } from './account-attempts.service';
import {
  EMAIL_CHANGE_CANCELLED_MESSAGE,
  EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE,
  EMAIL_CHANGE_CONFIRMED_MESSAGE,
  EMAIL_CHANGE_CONFIRM_PATH,
  EMAIL_CHANGE_INVALID_LINK_MESSAGE,
  EMAIL_CHANGE_LINK_TTL_HOURS,
  EMAIL_CHANGE_NO_PASSWORD_MESSAGE,
  EMAIL_CHANGE_REQUESTED_MESSAGE,
  EMAIL_CHANGE_SAME_EMAIL_MESSAGE,
  EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE,
  EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
} from './email-change.constants';

const DEFAULT_FRONTEND_URL = 'http://localhost:5173';

/** Respuesta de pedir el cambio: igual exista o no otra cuenta con esa dirección. */
export interface RequestedEmailChange {
  message: string;
  /** Dirección nueva enmascarada (`m•••@g•••.com`). */
  pendingEmail: string;
  /** ISO 8601: cuándo vence el enlace. */
  pendingEmailExpiresAt: string;
}

/** Cambio pendiente de una cuenta, tal como lo ve ella (enmascarado, sin token). */
export interface PendingEmailChangeView {
  pendingEmail: string;
  pendingEmailExpiresAt: string;
}

/** Resultado de cancelar. Idempotente: sin cambio pendiente responde igual. */
export interface CancelledEmailChange {
  message: string;
  cancelled: boolean;
}

/** Resultado de confirmar (el controller no expone `userId`). */
export interface ConfirmedEmailChange {
  /** Cuenta que cambió de correo (para la auditoría; no sale en la respuesta). */
  userId: string;
  message: string;
  /** Dirección nueva enmascarada. */
  email: string;
  /** La request traía la sesión de esa misma cuenta y se conservó. */
  sessionKept: boolean;
  /** Se cerraron las demás sesiones de la cuenta. */
  otherSessionsRevoked: boolean;
}

/** SHA-256 hex del token del enlace (lo único que se guarda). */
export function hashEmailChangeToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Fila de la cuenta que pide el cambio. */
interface AccountForChange {
  email: string;
  name: string;
  /** La dirección actual estaba confirmada o la cuenta activada (se le avisa). */
  confirmed: boolean;
}

/** Resultado interno de la transacción de confirmar. */
type ConfirmOutcome =
  | { kind: 'invalid' }
  | {
      kind: 'changed';
      userId: string;
      previousEmail: string;
      newEmail: string;
      name: string;
      previousWasConfirmed: boolean;
    };

/**
 * Cambio del correo PROPIO de una cuenta (docs/modulos/correos.md).
 *
 * Por qué NO se usa `user.changeEmail` de better-auth (verificado en 1.6.23,
 * `dist/api/routes/update-user.mjs`): no pide la contraseña (solo una sesión
 * "fresca"), el estado pendiente es un JWT sin estado (no se puede ver, cancelar
 * ni reemplazar, ni es de un solo uso), no cierra sesiones ni invalida los
 * enlaces de restablecimiento, y exponerlo exige abrir `/change-email` y
 * `/verify-email` con `requestType` en la lista blanca HTTP que el proyecto
 * mantiene cerrada. Por eso el pendiente es una tabla propia con token de un
 * solo uso guardado solo como hash.
 *
 * Reglas:
 *  - Pedir exige la contraseña actual y NO cambia el correo de la cuenta.
 *  - Sin enumeración: la respuesta es idéntica exista o no otra cuenta con la
 *    dirección (si existe, el pendiente se guarda con un token que nadie recibe
 *    y no se envía ninguna confirmación; confirmar falla con el mensaje genérico).
 *  - Los correos salen en segundo plano (tiempo de respuesta uniforme).
 */
@Injectable()
export class EmailChangeService {
  private readonly logger = new Logger(EmailChangeService.name);
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly usersService: UsersService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    private readonly betterAuthService: BetterAuthService,
    // Topes por cuenta guardados en la base: contraseñas incorrectas (compartido
    // con update-password y check-password) y pedidos de cambio (3 por hora).
    private readonly accountAttempts: AccountAttemptsService,
  ) {}

  private get frontendUrl(): string {
    return (
      this.configService.get<string>('FRONTEND_URL') || DEFAULT_FRONTEND_URL
    ).replace(/\/+$/, '');
  }

  // -----------------------------------------------------------------------
  // Pedir
  // -----------------------------------------------------------------------

  /**
   * `POST /auth/email-change`. Verifica la contraseña, guarda el cambio
   * pendiente (reemplaza al anterior) y avisa: enlace de confirmación a la
   * dirección NUEVA y aviso a la ACTUAL. El correo de la cuenta no cambia.
   */
  async requestChange(
    userId: string,
    dto: RequestEmailChangeDto,
    headers: Headers,
  ): Promise<RequestedEmailChange> {
    const account = await this.loadAccount(userId);
    if (!(await this.hasCredential(userId))) {
      throw new BadRequestException(EMAIL_CHANGE_NO_PASSWORD_MESSAGE);
    }
    await this.assertPasswordIsCorrect(userId, dto.currentPassword, headers);

    const newEmail = dto.newEmail.trim().toLowerCase();
    if (newEmail === account.email.toLowerCase()) {
      throw new BadRequestException(EMAIL_CHANGE_SAME_EMAIL_MESSAGE);
    }
    // Tope de pedidos por cuenta, en la base (sobrevive a reinicios y vale para
    // todas las instancias). Un pedido cuenta aunque después se reemplace o cancele.
    const requestSlot = await this.accountAttempts.reserve(
      userId,
      EMAIL_CHANGE_REQUEST_ATTEMPTS,
    );

    // Mismas operaciones exista o no la dirección: solo cambia si se envía el
    // enlace (en segundo plano, después).
    const taken = await this.isEmailTaken(newEmail);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + EMAIL_CHANGE_LINK_TTL_HOURS * 60 * 60 * 1000,
    );
    try {
      await this.dataSource.query(
        `INSERT INTO "pending_email_changes" ("userId", "newEmail", "tokenHash", "expiresAt")
           VALUES ($1, $2, $3, $4)
         ON CONFLICT ("userId") DO UPDATE SET
           "newEmail" = EXCLUDED."newEmail",
           "tokenHash" = EXCLUDED."tokenHash",
           "expiresAt" = EXCLUDED."expiresAt",
           "createdAt" = now()`,
        [userId, newEmail, hashEmailChangeToken(token), expiresAt],
      );
    } catch (error) {
      // Nada se guardó ni se envió: el pedido no debe gastar cupo.
      await requestSlot.release();
      this.logger.error(
        'No se pudo guardar el cambio de correo pendiente',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'No se pudo pedir el cambio de correo. Inténtalo de nuevo.',
      );
    }

    // Ya guardado: avisos en segundo plano (nunca lanzan ni demoran).
    void this.mailService.emailChangeRequested({
      userId,
      previousEmail: account.email,
      newEmail,
      name: account.name,
      previousWasConfirmed: account.confirmed,
    });
    if (!taken) {
      void this.mailService.emailChangeConfirmation({
        userId,
        newEmail,
        url: `${this.frontendUrl}${EMAIL_CHANGE_CONFIRM_PATH}?token=${token}`,
      });
    }

    return {
      message: EMAIL_CHANGE_REQUESTED_MESSAGE,
      pendingEmail: maskEmailForNotice(newEmail),
      pendingEmailExpiresAt: expiresAt.toISOString(),
    };
  }

  // -----------------------------------------------------------------------
  // Ver y cancelar
  // -----------------------------------------------------------------------

  /** Cambio pendiente vigente de la cuenta (enmascarado), o `null`. */
  async findPending(userId: string): Promise<PendingEmailChangeView | null> {
    const pending = await this.usersService.findPendingEmailChange(userId);
    if (!pending) {
      return null;
    }
    return {
      pendingEmail: maskEmailForNotice(pending.newEmail),
      pendingEmailExpiresAt: pending.expiresAt.toISOString(),
    };
  }

  /** `DELETE /auth/email-change`. Idempotente; el mensaje dice si había algo que cancelar. */
  async cancel(userId: string): Promise<CancelledEmailChange> {
    const result: unknown = await this.dataSource.query(
      `WITH removed AS (
         DELETE FROM "pending_email_changes" WHERE "userId" = $1 RETURNING 1
       ) SELECT count(*)::int AS "count" FROM removed`,
      [userId],
    );
    const cancelled = firstNumber(result, 'count') > 0;
    return {
      message: cancelled
        ? EMAIL_CHANGE_CANCELLED_MESSAGE
        : EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE,
      cancelled,
    };
  }

  // -----------------------------------------------------------------------
  // Confirmar
  // -----------------------------------------------------------------------

  /**
   * `POST /auth/email-change/confirm` (público, por token). Un token inexistente,
   * ya usado, vencido, o cuya dirección ya pertenece a otra cuenta responden lo
   * mismo (400, mensaje genérico).
   *
   * Al confirmar, en UNA transacción: el correo de la cuenta cambia, queda
   * confirmado, se borra el pendiente (un solo uso) y los enlaces de
   * restablecimiento pendientes. Después: se cierran las demás sesiones y se avisa
   * a la dirección ANTERIOR.
   *
   * Sesiones: se cierran TODAS salvo la de esta misma request cuando trae una
   * sesión válida de la misma cuenta (la persona abrió el enlace en su navegador
   * ya autenticado). El enlace es público, así que quien lo abre sin sesión (otro
   * equipo, el correo en el celular) cierra todas, incluida una robada. La sesión
   * conservada no queda con datos viejos: better-auth lee el usuario de la base
   * en cada request (no hay caché de cookie).
   */
  async confirm(
    token: string,
    headers: Headers,
  ): Promise<ConfirmedEmailChange> {
    const tokenHash = hashEmailChangeToken(token);
    let outcome: ConfirmOutcome;
    try {
      outcome = await this.dataSource.transaction((manager) =>
        this.applyChange(manager, tokenHash),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Otra cuenta tomó la dirección entre la comprobación y el cambio: el
        // pendiente ya no puede cumplirse.
        await this.deleteByHash(tokenHash);
        throw new BadRequestException(EMAIL_CHANGE_INVALID_LINK_MESSAGE);
      }
      this.logger.error(
        'No se pudo confirmar el cambio de correo',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'No se pudo confirmar el cambio de correo. Inténtalo de nuevo.',
      );
    }
    if (outcome.kind === 'invalid') {
      throw new BadRequestException(EMAIL_CHANGE_INVALID_LINK_MESSAGE);
    }

    const keepToken = await this.currentSessionToken(headers, outcome.userId);
    let otherSessionsRevoked = true;
    try {
      await this.usersService.revokeSessionsExcept(
        outcome.userId,
        keepToken,
        EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE,
      );
    } catch (error) {
      // El correo ya cambió: no se esconde detrás de un 500. Se registra y se
      // avisa en la respuesta que las demás sesiones siguen abiertas.
      otherSessionsRevoked = false;
      this.logger.error(
        'Cambio de correo confirmado, pero no se cerraron las demás sesiones',
        error instanceof Error ? error.stack : String(error),
      );
    }

    void this.mailService.emailChangedPrevious({
      userId: outcome.userId,
      previousEmail: outcome.previousEmail,
      newEmail: outcome.newEmail,
      name: outcome.name,
      previousWasConfirmed: outcome.previousWasConfirmed,
    });

    return {
      userId: outcome.userId,
      message: otherSessionsRevoked
        ? EMAIL_CHANGE_CONFIRMED_MESSAGE
        : `${EMAIL_CHANGE_CONFIRMED_MESSAGE} ${EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE}`,
      email: maskEmailForNotice(outcome.newEmail),
      sessionKept: keepToken !== null,
      otherSessionsRevoked,
    };
  }

  /**
   * Cuerpo de la transacción de confirmar. Orden de bloqueos: PRIMERO la cuenta
   * (`user`), DESPUÉS el pendiente: es el mismo orden de la anonimización
   * (bloquea `user` y luego borra el pendiente), así que las dos no se esperan
   * en círculo. El token se resuelve a su cuenta SIN bloquear, se bloquea la
   * cuenta y recién ahí se bloquea y revalida el pendiente: dos confirmaciones
   * simultáneas siguen consumiendo el token una sola vez (la segunda espera el
   * candado de la cuenta y ya no encuentra el pendiente).
   */
  private async applyChange(
    manager: EntityManager,
    tokenHash: string,
  ): Promise<ConfirmOutcome> {
    // 1) A qué cuenta pertenece el token, SIN bloquear nada todavía.
    const [owner] = rowsOf(
      await manager.query(
        `SELECT "userId" FROM "pending_email_changes"
          WHERE "tokenHash" = $1 AND "expiresAt" > now()`,
        [tokenHash],
      ),
    );
    const userId = text(owner?.userId);
    if (!userId) {
      return { kind: 'invalid' };
    }
    // 2) Se bloquea la CUENTA primero (mismo orden que la anonimización).
    const [user] = rowsOf(
      await manager.query(
        `SELECT "email", "name", "emailVerified", "activatedAt", "deletedAt", "anonymizedAt"
           FROM "user" WHERE "id" = $1 FOR UPDATE`,
        [userId],
      ),
    );
    // 3) Y recién ahora el pendiente, revalidado: si otra confirmación lo
    //    consumió mientras esperábamos el candado de la cuenta, ya no está.
    const [pending] = rowsOf(
      await manager.query(
        `SELECT "userId", "newEmail" FROM "pending_email_changes"
          WHERE "tokenHash" = $1 AND "expiresAt" > now()
          FOR UPDATE`,
        [tokenHash],
      ),
    );
    const newEmail = text(pending?.newEmail);
    if (!pending || text(pending.userId) !== userId || !newEmail) {
      return { kind: 'invalid' };
    }
    const discard = async (): Promise<ConfirmOutcome> => {
      await manager.query(
        'DELETE FROM "pending_email_changes" WHERE "tokenHash" = $1',
        [tokenHash],
      );
      return { kind: 'invalid' };
    };

    // Cuenta deshabilitada, anonimizada o inexistente: el cambio ya no aplica.
    if (!user || user.deletedAt != null || user.anonymizedAt != null) {
      return discard();
    }
    const [taken] = rowsOf(
      await manager.query(
        `SELECT 1 AS "taken" FROM "user" WHERE lower("email") = $1 AND "id" <> $2 LIMIT 1`,
        [newEmail, userId],
      ),
    );
    if (taken) {
      return discard();
    }

    const previousEmail = text(user.email) ?? '';
    await manager.query(
      `UPDATE "user" SET "email" = $1, "emailVerified" = true, "updatedAt" = now() WHERE "id" = $2`,
      [newEmail, userId],
    );
    await manager.query(
      'DELETE FROM "pending_email_changes" WHERE "tokenHash" = $1',
      [tokenHash],
    );
    // Los enlaces de restablecimiento/activación emitidos al correo anterior
    // dejan de servir (quien los tenga ya no entra a la cuenta con ellos).
    await manager.query(
      `DELETE FROM "verification" WHERE "value" = $1 AND "identifier" LIKE 'reset-password:%'`,
      [userId],
    );
    return {
      kind: 'changed',
      userId,
      previousEmail,
      newEmail,
      name: text(user.name) ?? '',
      previousWasConfirmed:
        user.emailVerified === true || user.activatedAt != null,
    };
  }

  // -----------------------------------------------------------------------
  // Internos
  // -----------------------------------------------------------------------

  private async deleteByHash(tokenHash: string): Promise<void> {
    try {
      await this.dataSource.query(
        'DELETE FROM "pending_email_changes" WHERE "tokenHash" = $1',
        [tokenHash],
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo borrar el cambio de correo pendiente: ${scrubPiiInText(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  /** La cuenta vigente (no deshabilitada ni anonimizada) que pide el cambio. */
  private async loadAccount(userId: string): Promise<AccountForChange> {
    const [row]: SqlRow[] = rowsOf(
      await this.dataSource.query(
        `SELECT "email", "name", ("emailVerified" OR "activatedAt" IS NOT NULL) AS "confirmed"
           FROM "user"
          WHERE "id" = $1 AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL`,
        [userId],
      ),
    );
    const email = text(row?.email);
    if (!row || !email) {
      throw new UnauthorizedException();
    }
    return {
      email,
      name: text(row.name) ?? '',
      confirmed: row.confirmed === true,
    };
  }

  private async hasCredential(userId: string): Promise<boolean> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT EXISTS(SELECT 1 FROM "account" WHERE "userId" = $1 AND "providerId" = 'credential') AS "exists"`,
        [userId],
      ),
    );
    return row?.exists === true;
  }

  /** ¿La dirección ya es de alguna cuenta (incluidas deshabilitadas y anonimizadas)? */
  private async isEmailTaken(email: string): Promise<boolean> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT 1 AS "taken" FROM "user" WHERE lower("email") = $1 LIMIT 1`,
        [email],
      ),
    );
    return rows.length > 0;
  }

  /** Verifica la contraseña con la credencial de better-auth (la misma del login). */
  private async assertPasswordIsCorrect(
    userId: string,
    password: string,
    headers: Headers,
  ): Promise<void> {
    // Se reserva el intento ANTES de verificar (429 si la cuenta ya agotó sus
    // contraseñas incorrectas) y se devuelve salvo que la contraseña sea incorrecta.
    const attempt = await this.accountAttempts.reserve(
      userId,
      WRONG_PASSWORD_ATTEMPTS,
    );
    let wrongPassword = false;
    try {
      await this.betterAuthService.api.verifyPassword({
        body: { password },
        headers,
      });
    } catch (error) {
      if (error instanceof BetterAuthAPIError) {
        const code = (error.body as { code?: string } | undefined)?.code;
        if (code === 'INVALID_PASSWORD') {
          wrongPassword = true;
          throw new BadRequestException(EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE);
        }
        if (code === 'UNAUTHORIZED') {
          throw new UnauthorizedException();
        }
      }
      this.logger.error(
        'Error al verificar la contraseña para el cambio de correo',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al verificar la contraseña',
      );
    } finally {
      if (!wrongPassword) {
        await attempt.release();
      }
    }
  }

  /**
   * Token de la sesión de la request si es de la cuenta `userId` (sin
   * extenderla); `null` si no hay sesión, es de otra cuenta o better-auth falla.
   */
  private async currentSessionToken(
    headers: Headers,
    userId: string,
  ): Promise<string | null> {
    try {
      const result: unknown = await this.betterAuthService.api.getSession({
        headers,
        query: { disableRefresh: true },
      });
      if (typeof result !== 'object' || result === null) {
        return null;
      }
      const { user, session } = result as {
        user?: { id?: unknown } | null;
        session?: { token?: unknown } | null;
      };
      return user?.id === userId &&
        typeof session?.token === 'string' &&
        session.token.length > 0
        ? session.token
        : null;
    } catch {
      return null;
    }
  }
}
