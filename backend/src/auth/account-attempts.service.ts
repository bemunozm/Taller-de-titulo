import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { rowsOf } from '../privacy/sql-rows';
import { ACCOUNT_ATTEMPTS_TABLE } from './entities/account-attempt.entity';
import type { AttemptPolicy } from './account-attempts.constants';

/** Un intento reservado. Por defecto CUENTA contra el tope; `release()` lo devuelve. */
export interface AttemptTicket {
  /**
   * Devuelve el cupo (el intento no cuenta). Se usa cuando el intento NO fue un
   * fallo de la persona: contraseña correcta, o un error nuestro. Nunca lanza.
   */
  release(): Promise<void>;
}

/** Puerto que usan los servicios (y sus pruebas) sin conocer la base. */
export interface AccountAttempts {
  /**
   * Reserva un intento de `userId` o lanza 429 si la política ya se agotó.
   * Atómico entre procesos: dos solicitudes simultáneas nunca superan el tope.
   */
  reserve(userId: string, policy: AttemptPolicy): Promise<AttemptTicket>;
}

/** Filas de más de esto se borran al reservar (el tope más largo es de 1 hora). */
const STALE_AFTER_SECONDS = 24 * 60 * 60;

/**
 * Contadores de intentos POR CUENTA guardados en la base (`account_attempts`).
 *
 * Por qué la base y no memoria: un contador en memoria se reinicia con cada
 * despliegue y vale solo para su proceso; con tres rutas y varias instancias el
 * tope real era un múltiplo del declarado (~60 contraseñas por hora con una
 * sesión robada). Acá el contador es uno por cuenta, compartido por las rutas y
 * por las instancias.
 *
 * Cómo: se RESERVA el intento ANTES de verificar la contraseña (insertando una
 * fila, bajo un candado asesor por cuenta y clase que serializa la cuenta y la
 * inserción) y se DEVUELVE si la contraseña era correcta. Reservar antes cierra
 * la carrera de "5 solicitudes simultáneas, todas ven 0 fallos"; devolver al
 * acertar hace que un acierto no consuma cupo y, a la vez, no borre los fallos
 * previos. Si el proceso muere a mitad, el cupo queda consumido (falla del
 * lado seguro).
 */
@Injectable()
export class AccountAttemptsService implements AccountAttempts {
  private readonly logger = new Logger(AccountAttemptsService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async reserve(userId: string, policy: AttemptPolicy): Promise<AttemptTicket> {
    const windowSeconds = policy.windowMs / 1000;
    const outcome = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`account-attempts:${policy.kind}:${userId}`],
      );
      const [window] = rowsOf(
        await manager.query(
          `SELECT count(*)::int AS "count",
                  CEIL(EXTRACT(EPOCH FROM (min("createdAt") + make_interval(secs => $3::double precision) - now())))::int AS "retryAfter"
             FROM "${ACCOUNT_ATTEMPTS_TABLE}"
            WHERE "userId" = $1 AND "kind" = $2
              AND "createdAt" > now() - make_interval(secs => $3::double precision)`,
          [userId, policy.kind, windowSeconds],
        ),
      );
      const used = typeof window?.count === 'number' ? window.count : 0;
      if (used >= policy.limit) {
        const retry =
          typeof window?.retryAfter === 'number' ? window.retryAfter : 1;
        return {
          blocked: true as const,
          retryAfterSeconds: Math.max(1, retry),
        };
      }
      const [inserted] = rowsOf(
        await manager.query(
          `INSERT INTO "${ACCOUNT_ATTEMPTS_TABLE}" ("userId", "kind") VALUES ($1, $2) RETURNING "id"`,
          [userId, policy.kind],
        ),
      );
      await manager.query(
        `DELETE FROM "${ACCOUNT_ATTEMPTS_TABLE}"
          WHERE "userId" = $1 AND "createdAt" < now() - make_interval(secs => $2::double precision)`,
        [userId, STALE_AFTER_SECONDS],
      );
      return { blocked: false as const, id: inserted?.id };
    });

    if (outcome.blocked) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: policy.message,
          error: 'Too Many Requests',
          retryAfterSeconds: outcome.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const id = typeof outcome.id === 'string' ? outcome.id : null;
    return { release: () => this.release(id) };
  }

  private async release(id: string | null): Promise<void> {
    if (!id) {
      return;
    }
    try {
      await this.dataSource.query(
        `DELETE FROM "${ACCOUNT_ATTEMPTS_TABLE}" WHERE "id" = $1`,
        [id],
      );
    } catch (error) {
      // Mejor consumir un cupo de más que fallar una solicitud ya resuelta.
      this.logger.warn(
        `No se pudo devolver un intento reservado: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
