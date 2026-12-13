import { HttpException, HttpStatus } from '@nestjs/common';
import type { AttemptPolicy } from '../auth/account-attempts.constants';
import type {
  AccountAttempts,
  AttemptTicket,
} from '../auth/account-attempts.service';

/**
 * `AccountAttempts` en memoria para las pruebas de los servicios que lo usan
 * (misma semántica que `AccountAttemptsService`: se reserva antes, `release`
 * devuelve el cupo, el 429 lleva el mensaje de la política agotada). Usa
 * `Date.now()`, así que respeta los temporizadores falsos de Jest. El SQL real
 * lo cubre `account-attempts.service.spec.ts` y el e2e `email-change`.
 */
export class InMemoryAccountAttempts implements AccountAttempts {
  private readonly rows = new Map<string, Array<{ id: number; at: number }>>();
  private nextId = 1;
  /** Reservas concedidas, en orden (para afirmar que van ANTES de verificar). */
  readonly reservations: Array<{ userId: string; kind: string }> = [];

  reserve(userId: string, policy: AttemptPolicy): Promise<AttemptTicket> {
    const key = `${policy.kind}|${userId}`;
    const now = Date.now();
    const live = (this.rows.get(key) ?? []).filter(
      (row) => now - row.at < policy.windowMs,
    );
    if (live.length >= policy.limit) {
      this.rows.set(key, live);
      return Promise.reject(
        new HttpException(
          { statusCode: 429, message: policy.message },
          HttpStatus.TOO_MANY_REQUESTS,
        ),
      );
    }
    const row = { id: this.nextId++, at: now };
    live.push(row);
    this.rows.set(key, live);
    this.reservations.push({ userId, kind: policy.kind });
    return Promise.resolve({
      release: () => {
        this.rows.set(
          key,
          (this.rows.get(key) ?? []).filter((other) => other.id !== row.id),
        );
        return Promise.resolve();
      },
    });
  }

  /** Intentos vivos de `userId` en la clase `kind` (para afirmar en los tests). */
  count(userId: string, kind: string, windowMs: number): number {
    const now = Date.now();
    return (this.rows.get(`${kind}|${userId}`) ?? []).filter(
      (row) => now - row.at < windowMs,
    ).length;
  }
}
