import { HttpStatus } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import {
  EMAIL_CHANGE_REQUEST_ATTEMPTS,
  WRONG_PASSWORD_ATTEMPTS,
  WRONG_PASSWORD_LOCKED_MESSAGE,
} from './account-attempts.constants';
import {
  AccountAttemptsService,
  type AttemptTicket,
} from './account-attempts.service';

const T0 = new Date('2026-12-13T12:00:00.000Z');
const MIN = 60 * 1000;

/**
 * Base falsa que entiende SOLO las sentencias del servicio. El SQL real
 * (candado asesor, ventana, devolución) lo ejercita el e2e `email-change`
 * contra Postgres; acá se fija la lógica y la forma del texto.
 */
class FakeAttemptsDb {
  rows: Array<{ id: string; userId: string; kind: string; at: number }> = [];
  statements: string[] = [];
  private seq = 0;

  query = (sql: string, params: readonly unknown[] = []): Promise<unknown> => {
    const text = sql.replace(/\s+/g, ' ').trim();
    this.statements.push(text);
    if (text.startsWith('SELECT pg_advisory_xact_lock')) {
      return Promise.resolve([{}]);
    }
    if (text.startsWith('SELECT count(*)::int AS "count"')) {
      const [userId, kind, seconds] = params as [string, string, number];
      const live = this.rows.filter(
        (row) =>
          row.userId === userId &&
          row.kind === kind &&
          row.at > Date.now() - seconds * 1000,
      );
      const oldest = Math.min(...live.map((row) => row.at));
      return Promise.resolve([
        {
          count: live.length,
          retryAfter: live.length
            ? Math.ceil((oldest + seconds * 1000 - Date.now()) / 1000)
            : null,
        },
      ]);
    }
    if (text.startsWith('INSERT INTO "account_attempts"')) {
      const [userId, kind] = params as [string, string];
      const id = `a-${(this.seq += 1)}`;
      this.rows.push({ id, userId, kind, at: Date.now() });
      return Promise.resolve([{ id }]);
    }
    if (text.startsWith('DELETE FROM "account_attempts" WHERE "userId"')) {
      const [userId, seconds] = params as [string, number];
      this.rows = this.rows.filter(
        (row) =>
          !(row.userId === userId && row.at < Date.now() - seconds * 1000),
      );
      return Promise.resolve([]);
    }
    if (text.startsWith('DELETE FROM "account_attempts" WHERE "id"')) {
      this.rows = this.rows.filter((row) => row.id !== params[0]);
      return Promise.resolve([]);
    }
    return Promise.reject(new Error(`FakeAttemptsDb: no reconocida: ${text}`));
  };

  transaction = async <T>(
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> => work({ query: this.query } as unknown as EntityManager);
}

describe('AccountAttemptsService', () => {
  let db: FakeAttemptsDb;
  let service: AccountAttemptsService;

  beforeEach(() => {
    jest.useFakeTimers({ now: T0, doNotFake: ['setImmediate', 'nextTick'] });
    db = new FakeAttemptsDb();
    service = new AccountAttemptsService({
      query: db.query,
      transaction: db.transaction,
    } as unknown as DataSource);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('reserva hasta el límite y el siguiente responde 429 con el mensaje de la política y el tiempo de espera', async () => {
    for (let i = 0; i < WRONG_PASSWORD_ATTEMPTS.limit; i += 1) {
      await service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS);
    }

    const blocked = service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS);
    await expect(blocked).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    await expect(blocked).rejects.toMatchObject({
      response: {
        statusCode: 429,
        message: WRONG_PASSWORD_LOCKED_MESSAGE,
        retryAfterSeconds: 15 * 60,
      },
    });
    // El bloqueado NO inserta: no se alarga solo el bloqueo reintentando.
    expect(db.rows).toHaveLength(WRONG_PASSWORD_ATTEMPTS.limit);
  });

  it('release devuelve el cupo; reservar de nuevo es posible', async () => {
    const tickets: AttemptTicket[] = [];
    for (let i = 0; i < 5; i += 1) {
      tickets.push(await service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS));
    }
    await tickets[2].release();

    await expect(
      service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS),
    ).resolves.toBeDefined();
    await expect(
      service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('la ventana se desliza: a los 15 minutos vuelve a haber cupo', async () => {
    for (let i = 0; i < 5; i += 1) {
      await service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS);
    }
    jest.setSystemTime(new Date(T0.getTime() + 15 * MIN + 1000));

    await expect(
      service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS),
    ).resolves.toBeDefined();
  });

  it('las clases y las cuentas no se mezclan', async () => {
    for (let i = 0; i < 5; i += 1) {
      await service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS);
    }

    await expect(
      service.reserve('u-1', EMAIL_CHANGE_REQUEST_ATTEMPTS),
    ).resolves.toBeDefined();
    await expect(
      service.reserve('u-2', WRONG_PASSWORD_ATTEMPTS),
    ).resolves.toBeDefined();
  });

  it('pedidos de cambio: 3 por hora, el 4.º es 429 con su propio mensaje', async () => {
    for (let i = 0; i < 3; i += 1) {
      await service.reserve('u-1', EMAIL_CHANGE_REQUEST_ATTEMPTS);
    }
    await expect(
      service.reserve('u-1', EMAIL_CHANGE_REQUEST_ATTEMPTS),
    ).rejects.toMatchObject({
      response: { message: EMAIL_CHANGE_REQUEST_ATTEMPTS.message },
    });
  });

  it('serializa por cuenta y clase con un candado asesor de transacción ANTES de contar, y limpia filas viejas', async () => {
    await service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS);

    const [lock, count, insert, cleanup] = db.statements;
    expect(lock).toContain('pg_advisory_xact_lock');
    expect(count).toContain('count(*)');
    expect(insert).toContain('INSERT INTO "account_attempts"');
    expect(cleanup).toContain('DELETE FROM "account_attempts"');
  });

  it('un fallo al devolver el cupo no lanza (se consume un cupo de más, no se rompe la solicitud)', async () => {
    const ticket = await service.reserve('u-1', WRONG_PASSWORD_ATTEMPTS);
    const failing = new AccountAttemptsService({
      query: jest.fn().mockRejectedValue(new Error('db caída')),
      transaction: db.transaction,
    } as unknown as DataSource);
    const other = await failing.reserve('u-2', WRONG_PASSWORD_ATTEMPTS);

    await expect(ticket.release()).resolves.toBeUndefined();
    await expect(other.release()).resolves.toBeUndefined();
  });
});
