import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { APIError as BetterAuthAPIError } from 'better-auth/api';
import { createHash } from 'crypto';
import type { DataSource, EntityManager } from 'typeorm';
import type { MailService } from '../mail/mail.service';
import type { UsersService } from '../users/users.service';
import {
  EMAIL_CHANGE_CANCELLED_MESSAGE,
  EMAIL_CHANGE_CONFIRMED_MESSAGE,
  EMAIL_CHANGE_INVALID_LINK_MESSAGE,
  EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE,
  EMAIL_CHANGE_NO_PASSWORD_MESSAGE,
  EMAIL_CHANGE_REQUESTED_MESSAGE,
  EMAIL_CHANGE_SAME_EMAIL_MESSAGE,
  EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE,
  EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE,
  EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
} from './email-change.constants';
import { InMemoryAccountAttempts } from '../test-utils/in-memory-account-attempts';
import type { AccountAttemptsService } from './account-attempts.service';
import { WRONG_PASSWORD_LOCKED_MESSAGE } from './account-attempts.constants';
import {
  EmailChangeService,
  hashEmailChangeToken,
} from './email-change.service';

/** Cuenta de la base falsa. */
interface FakeUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  activatedAt: Date | null;
  deletedAt: Date | null;
  anonymizedAt: Date | null;
  hasCredential: boolean;
}

interface FakePending {
  userId: string;
  newEmail: string;
  tokenHash: string;
  expiresAt: Date;
}

const T0 = new Date('2026-12-13T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;

/**
 * Base de datos en memoria que entiende SOLO las sentencias que usa el servicio
 * (se reconocen por su forma). Así las pruebas verifican el comportamiento
 * (un solo uso, vencimiento, reemplazo, dirección tomada) y no el texto del SQL.
 * Una sentencia que no reconoce lanza: nada pasa en silencio.
 */
class FakeDb {
  users = new Map<string, FakeUser>();
  pending = new Map<string, FakePending>();
  /** `value` (id de usuario) de las filas de `verification` de restablecimiento. */
  resetLinks: string[] = [];
  /** Sentencias ejecutadas, con los espacios normalizados (para fijar el SQL que importa). */
  statements: string[] = [];
  /** Hace fallar el INSERT del pendiente. */
  failInsert = false;
  /** Se ejecuta justo antes del UPDATE de `user` (simula una carrera). */
  beforeUserUpdate: (() => void) | null = null;

  addUser(partial: Partial<FakeUser> & { id: string; email: string }): void {
    this.users.set(partial.id, {
      name: 'Ana Rojas',
      emailVerified: true,
      activatedAt: null,
      deletedAt: null,
      anonymizedAt: null,
      hasCredential: true,
      ...partial,
    });
  }

  private now(): Date {
    return new Date(Date.now());
  }

  /** Copia de trabajo para que un rollback no deje cambios (transacción simple). */
  snapshot(): { users: string; pending: string; resetLinks: string[] } {
    return {
      users: JSON.stringify([...this.users.entries()]),
      pending: JSON.stringify([...this.pending.entries()]),
      resetLinks: [...this.resetLinks],
    };
  }

  restore(snapshot: {
    users: string;
    pending: string;
    resetLinks: string[];
  }): void {
    const revive = <T>(raw: string): Map<string, T> =>
      new Map(
        JSON.parse(raw, (_key, value: unknown) =>
          typeof value === 'string' &&
          /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)
            ? new Date(value)
            : value,
        ) as Array<[string, T]>,
      );
    this.users = revive<FakeUser>(snapshot.users);
    this.pending = revive<FakePending>(snapshot.pending);
    this.resetLinks = snapshot.resetLinks;
  }

  query = (sql: string, params: readonly unknown[] = []): Promise<unknown> => {
    try {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      this.statements.push(normalized);
      return Promise.resolve(this.run(normalized, params));
    } catch (error) {
      return Promise.reject(error as Error);
    }
  };

  private run(sql: string, params: readonly unknown[]): unknown {
    if (sql.startsWith('SELECT "email", "name", ("emailVerified" OR')) {
      const user = this.users.get(params[0] as string);
      return user && !user.deletedAt && !user.anonymizedAt
        ? [
            {
              email: user.email,
              name: user.name,
              confirmed: user.emailVerified || user.activatedAt !== null,
            },
          ]
        : [];
    }
    if (sql.startsWith('SELECT EXISTS(SELECT 1 FROM "account"')) {
      return [{ exists: this.users.get(params[0] as string)?.hasCredential }];
    }
    if (
      sql.startsWith(
        'SELECT 1 AS "taken" FROM "user" WHERE lower("email") = $1',
      )
    ) {
      const exceptId = sql.includes('"id" <> $2') ? params[1] : undefined;
      const taken = [...this.users.values()].some(
        (user) =>
          user.email.toLowerCase() === params[0] && user.id !== exceptId,
      );
      return taken ? [{ taken: 1 }] : [];
    }
    if (sql.startsWith('INSERT INTO "pending_email_changes"')) {
      if (this.failInsert) {
        throw new Error('db down');
      }
      const [userId, newEmail, tokenHash, expiresAt] = params as [
        string,
        string,
        string,
        Date,
      ];
      this.pending.set(userId, { userId, newEmail, tokenHash, expiresAt });
      return [];
    }
    if (
      sql.startsWith('WITH removed AS ( DELETE FROM "pending_email_changes"')
    ) {
      const had = this.pending.delete(params[0] as string);
      return [{ count: had ? 1 : 0 }];
    }
    if (sql.startsWith('SELECT "userId" FROM "pending_email_changes"')) {
      const row = [...this.pending.values()].find(
        (pending) =>
          pending.tokenHash === params[0] &&
          pending.expiresAt.getTime() > this.now().getTime(),
      );
      return row ? [{ userId: row.userId }] : [];
    }
    if (
      sql.startsWith('SELECT "userId", "newEmail" FROM "pending_email_changes"')
    ) {
      const row = [...this.pending.values()].find(
        (pending) =>
          pending.tokenHash === params[0] &&
          pending.expiresAt.getTime() > this.now().getTime(),
      );
      return row ? [{ userId: row.userId, newEmail: row.newEmail }] : [];
    }
    if (
      sql.startsWith('SELECT "email", "name", "emailVerified", "activatedAt"')
    ) {
      const user = this.users.get(params[0] as string);
      return user ? [{ ...user }] : [];
    }
    if (sql.startsWith('UPDATE "user" SET "email" = $1')) {
      this.beforeUserUpdate?.();
      const user = this.users.get(params[1] as string);
      if (!user) {
        return [];
      }
      const clash = [...this.users.values()].some(
        (other) => other.id !== user.id && other.email === params[0],
      );
      if (clash) {
        throw Object.assign(new Error('duplicate key'), {
          code: '23505',
          driverError: { code: '23505', constraint: 'UQ_user_email' },
        });
      }
      user.email = params[0] as string;
      user.emailVerified = true;
      return [];
    }
    if (
      sql.startsWith(
        'DELETE FROM "pending_email_changes" WHERE "tokenHash" = $1',
      )
    ) {
      for (const [userId, pending] of this.pending) {
        if (pending.tokenHash === params[0]) {
          this.pending.delete(userId);
        }
      }
      return [];
    }
    if (sql.startsWith('DELETE FROM "verification" WHERE "value" = $1')) {
      this.resetLinks = this.resetLinks.filter((id) => id !== params[0]);
      return [];
    }
    throw new Error(`FakeDb: sentencia no reconocida: ${sql}`);
  }

  transaction = async <T>(
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> => {
    const before = this.snapshot();
    try {
      return await work({ query: this.query } as unknown as EntityManager);
    } catch (error) {
      this.restore(before);
      throw error;
    }
  };
}

describe('EmailChangeService', () => {
  let db: FakeDb;
  let service: EmailChangeService;
  let mail: {
    emailChangeRequested: jest.Mock;
    emailChangeConfirmation: jest.Mock;
    emailChangedPrevious: jest.Mock;
  };
  let users: {
    findPendingEmailChange: jest.Mock;
    revokeSessionsExcept: jest.Mock;
  };
  let attempts: InMemoryAccountAttempts;
  let verifyPassword: jest.Mock;
  let getSession: jest.Mock;
  const headers = new Headers({ cookie: 'better-auth.session_token=abc' });

  /** El enlace que salió hacia la dirección nueva (la única vía de obtener el token). */
  function confirmationUrl(call = 0): string {
    const [[input]] = mail.emailChangeConfirmation.mock.calls.slice(call) as [
      [{ url: string }],
    ];
    return input.url;
  }
  function tokenOf(url: string): string {
    return new URL(url).searchParams.get('token') as string;
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.useFakeTimers({ now: T0, doNotFake: ['setImmediate', 'nextTick'] });
    db = new FakeDb();
    db.addUser({ id: 'u-1', email: 'viejo@example.com' });
    db.addUser({ id: 'u-2', email: 'ocupado@example.com', name: 'Otra' });
    mail = {
      emailChangeRequested: jest.fn().mockResolvedValue(undefined),
      emailChangeConfirmation: jest.fn().mockResolvedValue(undefined),
      emailChangedPrevious: jest.fn().mockResolvedValue(undefined),
    };
    users = {
      findPendingEmailChange: jest.fn((userId: string) => {
        const row = db.pending.get(userId);
        return Promise.resolve(
          row && row.expiresAt.getTime() > Date.now()
            ? { newEmail: row.newEmail, expiresAt: row.expiresAt }
            : null,
        );
      }),
      revokeSessionsExcept: jest.fn().mockResolvedValue(undefined),
    };
    attempts = new InMemoryAccountAttempts();
    verifyPassword = jest.fn().mockResolvedValue({ status: true });
    getSession = jest.fn().mockResolvedValue(null);
    service = new EmailChangeService(
      {
        query: db.query,
        transaction: db.transaction,
      } as unknown as DataSource,
      users as unknown as UsersService,
      mail as unknown as MailService,
      {
        get: (key: string) =>
          key === 'FRONTEND_URL' ? 'https://vigilia.example/' : undefined,
      } as unknown as ConfigService,
      { api: { verifyPassword, getSession } } as unknown as BetterAuthService,
      attempts as unknown as AccountAttemptsService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const request = (
    newEmail = 'Nuevo.Correo@Example.com',
    userId = 'u-1',
    currentPassword = 'clave-actual-1',
  ) => service.requestChange(userId, { newEmail, currentPassword }, headers);

  describe('pedir el cambio', () => {
    it('con la contraseña correcta guarda el pendiente y NO cambia el correo de la cuenta', async () => {
      const result = await request();

      expect(verifyPassword).toHaveBeenCalledWith({
        body: { password: 'clave-actual-1' },
        headers,
      });
      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
      expect(db.users.get('u-1')?.emailVerified).toBe(true);
      const row = db.pending.get('u-1');
      expect(row?.newEmail).toBe('nuevo.correo@example.com');
      expect(row?.expiresAt.toISOString()).toBe(
        new Date(T0.getTime() + HOUR_MS).toISOString(),
      );
      expect(result).toEqual({
        message: EMAIL_CHANGE_REQUESTED_MESSAGE,
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      });
    });

    it('guarda SOLO el hash del token: la fila no contiene el token del enlace', async () => {
      await request();

      const token = tokenOf(confirmationUrl());
      const row = db.pending.get('u-1');
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(row?.tokenHash).toBe(
        createHash('sha256').update(token).digest('hex'),
      );
      expect(JSON.stringify(row)).not.toContain(token);
    });

    it('envía el enlace a la dirección NUEVA (ruta del frontend) y el aviso a la ACTUAL', async () => {
      await request();

      expect(mail.emailChangeConfirmation).toHaveBeenCalledTimes(1);
      expect(mail.emailChangeConfirmation).toHaveBeenCalledWith({
        userId: 'u-1',
        newEmail: 'nuevo.correo@example.com',
        url: expect.stringMatching(
          /^https:\/\/vigilia\.example\/auth\/confirm-email-change\?token=[A-Za-z0-9_-]{43}$/,
        ) as string,
      });
      expect(mail.emailChangeRequested).toHaveBeenCalledWith({
        userId: 'u-1',
        previousEmail: 'viejo@example.com',
        newEmail: 'nuevo.correo@example.com',
        name: 'Ana Rojas',
        previousWasConfirmed: true,
      });
    });

    it('una cuenta sin confirmar ni activar: el aviso a la actual lo decide previousWasConfirmed=false', async () => {
      db.addUser({
        id: 'u-3',
        email: 'nueva@example.com',
        emailVerified: false,
        activatedAt: null,
      });

      await request('otra@example.com', 'u-3');

      expect(mail.emailChangeRequested).toHaveBeenCalledWith(
        expect.objectContaining({ previousWasConfirmed: false }),
      );
    });

    it('contraseña incorrecta: 400 genérico, no guarda nada ni envía nada', async () => {
      verifyPassword.mockRejectedValue(
        new BetterAuthAPIError('BAD_REQUEST', {
          code: 'INVALID_PASSWORD',
          message: 'Invalid password',
        }),
      );

      const attempt = request();

      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(
        EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
      );
      expect(db.pending.size).toBe(0);
      expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
      expect(mail.emailChangeRequested).not.toHaveBeenCalled();
    });

    it('sin sesión válida para better-auth: 401', async () => {
      verifyPassword.mockRejectedValue(
        new BetterAuthAPIError('UNAUTHORIZED', { code: 'UNAUTHORIZED' }),
      );

      await expect(request()).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('una cuenta sin contraseña propia (pendiente de activar) no puede pedirlo ni se verifica nada', async () => {
      db.addUser({ id: 'u-3', email: 'p@example.com', hasCredential: false });

      const attempt = request('otra@example.com', 'u-3');

      await expect(attempt).rejects.toThrow(EMAIL_CHANGE_NO_PASSWORD_MESSAGE);
      expect(verifyPassword).not.toHaveBeenCalled();
      expect(db.pending.size).toBe(0);
    });

    it('una cuenta deshabilitada o anonimizada: 401', async () => {
      db.addUser({ id: 'u-3', email: 'd@example.com', deletedAt: T0 });

      await expect(request('otra@example.com', 'u-3')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('la misma dirección que la actual (otra capitalización): 400', async () => {
      await expect(request('VIEJO@Example.com')).rejects.toThrow(
        EMAIL_CHANGE_SAME_EMAIL_MESSAGE,
      );
      expect(db.pending.size).toBe(0);
    });

    it('un fallo de la base al guardar: 500 y no se envía ningún correo', async () => {
      db.failInsert = true;

      await expect(request()).rejects.toThrow('No se pudo pedir');
      expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
      expect(mail.emailChangeRequested).not.toHaveBeenCalled();
    });

    it('pedir otro cambio REEMPLAZA al anterior: el enlace viejo deja de servir', async () => {
      await request('primero@example.com');
      const firstToken = tokenOf(confirmationUrl(0));
      await request('segundo@example.com');
      const secondToken = tokenOf(confirmationUrl(1));

      expect(db.pending.size).toBe(1);
      expect(db.pending.get('u-1')?.newEmail).toBe('segundo@example.com');
      await expect(service.confirm(firstToken, headers)).rejects.toThrow(
        EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      );
      await expect(service.confirm(secondToken, headers)).resolves.toEqual(
        expect.objectContaining({ userId: 'u-1' }),
      );
      expect(db.users.get('u-1')?.email).toBe('segundo@example.com');
    });

    it('límite por cuenta: el 4.º pedido de la hora responde 429; la contraseña incorrecta no gasta cupo; pasada la hora vuelve a servir', async () => {
      verifyPassword.mockRejectedValueOnce(
        new BetterAuthAPIError('BAD_REQUEST', { code: 'INVALID_PASSWORD' }),
      );
      await expect(request('a@example.com')).rejects.toBeInstanceOf(
        BadRequestException,
      );

      await request('a@example.com');
      await request('b@example.com');
      await request('c@example.com');
      const fourth = request('d@example.com');

      await expect(fourth).rejects.toBeInstanceOf(HttpException);
      await expect(fourth).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
        message: EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE,
      });
      expect(db.pending.get('u-1')?.newEmail).toBe('c@example.com');

      jest.setSystemTime(new Date(T0.getTime() + HOUR_MS + 1));
      await expect(request('d@example.com')).resolves.toBeDefined();
    });

    it('el tope de pedidos vive en el contador compartido (base): otra instancia del servicio ve los mismos pedidos', async () => {
      await request('a@example.com');
      await request('b@example.com');
      await request('c@example.com');

      const otherInstance = new EmailChangeService(
        {
          query: db.query,
          transaction: db.transaction,
        } as unknown as DataSource,
        users as unknown as UsersService,
        mail as unknown as MailService,
        { get: () => undefined } as unknown as ConfigService,
        { api: { verifyPassword, getSession } } as unknown as BetterAuthService,
        attempts as unknown as AccountAttemptsService,
      );
      await expect(
        otherInstance.requestChange(
          'u-1',
          { newEmail: 'd@example.com', currentPassword: 'x' },
          headers,
        ),
      ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
    });

    it('un fallo al guardar devuelve el cupo del pedido (no se gastó nada)', async () => {
      db.failInsert = true;
      for (let i = 0; i < 4; i += 1) {
        await expect(request('a@example.com')).rejects.toThrow();
      }
      db.failInsert = false;
      await expect(request('a@example.com')).resolves.toBeDefined();
    });

    it('la contraseña se verifica DESPUÉS de reservar el intento del contador compartido; un acierto lo devuelve, un fallo lo conserva', async () => {
      await request('a@example.com');
      expect(attempts.reservations[0]).toEqual({
        userId: 'u-1',
        kind: 'wrong-password',
      });
      expect(attempts.count('u-1', 'wrong-password', HOUR_MS)).toBe(0);

      verifyPassword.mockRejectedValueOnce(
        new BetterAuthAPIError('BAD_REQUEST', { code: 'INVALID_PASSWORD' }),
      );
      await expect(request('b@example.com')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(attempts.count('u-1', 'wrong-password', HOUR_MS)).toBe(1);
    });

    it('5 contraseñas incorrectas bloquean el pedido con 429 (mensaje del contador) SIN consultar better-auth', async () => {
      verifyPassword.mockRejectedValue(
        new BetterAuthAPIError('BAD_REQUEST', { code: 'INVALID_PASSWORD' }),
      );
      for (let i = 0; i < 5; i += 1) {
        await expect(request('a@example.com')).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
      verifyPassword.mockClear();

      await expect(request('a@example.com')).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
        message: WRONG_PASSWORD_LOCKED_MESSAGE,
      });
      expect(verifyPassword).not.toHaveBeenCalled();
    });

    it('el límite es por cuenta: otra cuenta sigue pudiendo', async () => {
      await request('a@example.com');
      await request('b@example.com');
      await request('c@example.com');

      await expect(request('z@example.com', 'u-2')).resolves.toBeDefined();
    });
  });

  describe('sin enumeración: la dirección ya pertenece a otra cuenta', () => {
    it('la respuesta es idéntica en forma y mensaje, y NO sale ningún enlace de confirmación', async () => {
      const free = await request('libre@example.com');
      mail.emailChangeConfirmation.mockClear();
      const taken = await request('ocupado@example.com');

      expect(Object.keys(taken)).toEqual(Object.keys(free));
      expect(taken.message).toBe(free.message);
      expect(taken.pendingEmail).toMatch(/^o•••@e•••\.com$/);
      expect(taken.pendingEmailExpiresAt).toBe(free.pendingEmailExpiresAt);
      expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
    });

    it('también si la dueña de la dirección está deshabilitada o anonimizada (restricción única)', async () => {
      db.addUser({
        id: 'u-4',
        email: 'baja@example.com',
        deletedAt: T0,
        anonymizedAt: T0,
      });

      const result = await request('Baja@Example.com');

      expect(result.message).toBe(EMAIL_CHANGE_REQUESTED_MESSAGE);
      expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
    });

    it('se guarda igual (la persona ve su pendiente) pero el token nadie lo recibió: confirmar falla con el mensaje genérico y la dirección ajena no se toca', async () => {
      await request('ocupado@example.com');

      expect(db.pending.get('u-1')?.newEmail).toBe('ocupado@example.com');
      // Ningún token razonable lo confirma (el real jamás salió del servicio).
      for (const guess of ['', 'a', 'x'.repeat(43), 'ocupado@example.com']) {
        await expect(service.confirm(guess, headers)).rejects.toThrow(
          EMAIL_CHANGE_INVALID_LINK_MESSAGE,
        );
      }
      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
      expect(db.users.get('u-2')?.email).toBe('ocupado@example.com');
    });

    it('el aviso a la dirección ACTUAL sale igual (no depende de si la nueva existe)', async () => {
      await request('ocupado@example.com');

      expect(mail.emailChangeRequested).toHaveBeenCalledTimes(1);
    });

    it('la dirección quedó tomada entre el pedido y la confirmación: 400 genérico, correo sin cambios y pendiente borrado', async () => {
      await request('carrera@example.com');
      const token = tokenOf(confirmationUrl());
      db.addUser({ id: 'u-5', email: 'carrera@example.com' });

      await expect(service.confirm(token, headers)).rejects.toThrow(
        EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      );

      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
      expect(db.pending.size).toBe(0);
      expect(users.revokeSessionsExcept).not.toHaveBeenCalled();
      expect(mail.emailChangedPrevious).not.toHaveBeenCalled();
    });

    it('la dirección se toma JUSTO al aplicar el cambio (violación de unicidad): 400 genérico, sin cambios y pendiente borrado', async () => {
      await request('carrera@example.com');
      const token = tokenOf(confirmationUrl());
      db.beforeUserUpdate = () =>
        db.addUser({ id: 'u-5', email: 'carrera@example.com' });

      await expect(service.confirm(token, headers)).rejects.toThrow(
        EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      );

      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
      expect(db.pending.size).toBe(0);
    });
  });

  describe('confirmar', () => {
    it('cambia el correo, lo deja confirmado, avisa a la dirección ANTERIOR y borra el pendiente', async () => {
      await request();
      const token = tokenOf(confirmationUrl());

      const result = await service.confirm(token, headers);

      const user = db.users.get('u-1');
      expect(user?.email).toBe('nuevo.correo@example.com');
      expect(user?.emailVerified).toBe(true);
      expect(db.pending.size).toBe(0);
      expect(mail.emailChangedPrevious).toHaveBeenCalledWith({
        userId: 'u-1',
        previousEmail: 'viejo@example.com',
        newEmail: 'nuevo.correo@example.com',
        name: 'Ana Rojas',
        previousWasConfirmed: true,
      });
      expect(result).toEqual({
        userId: 'u-1',
        message: EMAIL_CHANGE_CONFIRMED_MESSAGE,
        email: 'n•••@e•••.com',
        sessionKept: false,
        otherSessionsRevoked: true,
      });
    });

    it('invalida los enlaces de restablecimiento pendientes de la cuenta (y solo los de ella)', async () => {
      db.resetLinks = ['u-1', 'u-2', 'u-1'];
      await request();

      await service.confirm(tokenOf(confirmationUrl()), headers);

      expect(db.resetLinks).toEqual(['u-2']);
    });

    it('sin sesión en la request: cierra TODAS las sesiones de la cuenta', async () => {
      await request();

      await service.confirm(tokenOf(confirmationUrl()), headers);

      expect(users.revokeSessionsExcept).toHaveBeenCalledWith(
        'u-1',
        null,
        EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE,
      );
    });

    it('con la sesión de la MISMA cuenta en la request: conserva solo esa y lo informa', async () => {
      await request();
      getSession.mockResolvedValue({
        user: { id: 'u-1' },
        session: { token: 'tok-actual' },
      });

      const result = await service.confirm(tokenOf(confirmationUrl()), headers);

      expect(getSession).toHaveBeenCalledWith({
        headers,
        query: { disableRefresh: true },
      });
      expect(users.revokeSessionsExcept).toHaveBeenCalledWith(
        'u-1',
        'tok-actual',
        EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE,
      );
      expect(result.sessionKept).toBe(true);
    });

    it('con la sesión de OTRA cuenta (o si better-auth falla): no conserva ninguna', async () => {
      await request();
      const token = tokenOf(confirmationUrl());
      getSession.mockResolvedValueOnce({
        user: { id: 'u-2' },
        session: { token: 'tok-ajeno' },
      });
      await service.confirm(token, headers);
      expect(users.revokeSessionsExcept).toHaveBeenLastCalledWith(
        'u-1',
        null,
        expect.any(String),
      );

      await request('otro@example.com');
      getSession.mockRejectedValueOnce(new Error('auth down'));
      const second = await service.confirm(
        tokenOf(confirmationUrl(1)),
        headers,
      );
      expect(users.revokeSessionsExcept).toHaveBeenLastCalledWith(
        'u-1',
        null,
        expect.any(String),
      );
      expect(second.sessionKept).toBe(false);
    });

    it('si no se pueden cerrar las demás sesiones: el correo YA cambió, no se oculta tras un 500 y la respuesta lo avisa', async () => {
      await request();
      users.revokeSessionsExcept.mockRejectedValue(new Error('adapter down'));

      const result = await service.confirm(tokenOf(confirmationUrl()), headers);

      expect(db.users.get('u-1')?.email).toBe('nuevo.correo@example.com');
      expect(result.otherSessionsRevoked).toBe(false);
      expect(result.message).toContain(EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE);
      expect(mail.emailChangedPrevious).toHaveBeenCalledTimes(1);
    });

    it('el token es de UN solo uso: la segunda vez es 400 y no se avisa ni se cierran sesiones otra vez', async () => {
      await request();
      const token = tokenOf(confirmationUrl());
      await service.confirm(token, headers);
      mail.emailChangedPrevious.mockClear();
      users.revokeSessionsExcept.mockClear();

      const again = service.confirm(token, headers);

      await expect(again).rejects.toBeInstanceOf(BadRequestException);
      await expect(again).rejects.toThrow(EMAIL_CHANGE_INVALID_LINK_MESSAGE);
      expect(mail.emailChangedPrevious).not.toHaveBeenCalled();
      expect(users.revokeSessionsExcept).not.toHaveBeenCalled();
    });

    it('vencido (más de 1 hora): 400, el correo no cambia', async () => {
      await request();
      const token = tokenOf(confirmationUrl());
      jest.setSystemTime(new Date(T0.getTime() + HOUR_MS + 1));

      await expect(service.confirm(token, headers)).rejects.toThrow(
        EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      );

      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
      expect(users.revokeSessionsExcept).not.toHaveBeenCalled();
    });

    it('justo antes de vencer todavía sirve', async () => {
      await request();
      const token = tokenOf(confirmationUrl());
      jest.setSystemTime(new Date(T0.getTime() + HOUR_MS - 1));

      await expect(service.confirm(token, headers)).resolves.toBeDefined();
    });

    it('token inexistente: el mismo 400 que un token vencido o usado', async () => {
      const unknown = service.confirm('no-existe', headers);

      await expect(unknown).rejects.toBeInstanceOf(BadRequestException);
      await expect(unknown).rejects.toThrow(EMAIL_CHANGE_INVALID_LINK_MESSAGE);
    });

    it('la cuenta se deshabilitó (o anonimizó) entretanto: 400 genérico, correo sin cambios y pendiente borrado', async () => {
      await request();
      const token = tokenOf(confirmationUrl());
      const user = db.users.get('u-1') as FakeUser;
      user.deletedAt = T0;

      await expect(service.confirm(token, headers)).rejects.toThrow(
        EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      );

      expect(user.email).toBe('viejo@example.com');
      expect(db.pending.size).toBe(0);
    });

    it('mientras hay un cambio pendiente la cuenta sigue usando la dirección anterior', async () => {
      await request();

      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
      expect((await service.findPending('u-1'))?.pendingEmail).toBe(
        'n•••@e•••.com',
      );
    });
  });

  describe('ver y cancelar', () => {
    it('findPending: dirección enmascarada y vencimiento, nunca el token ni la dirección completa', async () => {
      await request();

      const view = await service.findPending('u-1');

      expect(view).toEqual({
        pendingEmail: 'n•••@e•••.com',
        pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z',
      });
      expect(JSON.stringify(view)).not.toContain('nuevo.correo');
      expect(JSON.stringify(view)).not.toContain(tokenOf(confirmationUrl()));
    });

    it('sin pendiente, o vencido, no hay nada que ver', async () => {
      expect(await service.findPending('u-1')).toBeNull();

      await request();
      jest.setSystemTime(new Date(T0.getTime() + HOUR_MS + 1));

      expect(await service.findPending('u-1')).toBeNull();
    });

    it('cancelar borra el pendiente: el enlace deja de servir; es idempotente', async () => {
      await request();
      const token = tokenOf(confirmationUrl());

      expect(await service.cancel('u-1')).toEqual({
        message: EMAIL_CHANGE_CANCELLED_MESSAGE,
        cancelled: true,
      });
      expect(await service.cancel('u-1')).toEqual({
        message: EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE,
        cancelled: false,
      });
      expect(EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE).toBe(
        'No había un cambio de correo pendiente.',
      );

      await expect(service.confirm(token, headers)).rejects.toThrow(
        EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      );
      expect(db.users.get('u-1')?.email).toBe('viejo@example.com');
    });

    it('cancelar solo toca el pendiente de la propia cuenta', async () => {
      await request('a@example.com');
      await request('b@example.com', 'u-2');

      await service.cancel('u-1');

      expect(db.pending.has('u-1')).toBe(false);
      expect(db.pending.has('u-2')).toBe(true);
    });
  });

  describe('el SQL que sostiene las garantías (la base falsa no lo interpreta: se fija el texto)', () => {
    const statement = (start: string): string =>
      db.statements.find((sql) => sql.startsWith(start)) as string;

    it('confirmar busca por HASH, solo vigentes y bloqueando la fila (dos confirmaciones simultáneas no pasan las dos)', async () => {
      await request();
      await service.confirm(tokenOf(confirmationUrl()), headers);

      const select = statement(
        'SELECT "userId", "newEmail" FROM "pending_email_changes"',
      );
      expect(select).toContain(
        'WHERE "tokenHash" = $1 AND "expiresAt" > now()',
      );
      expect(select.endsWith('FOR UPDATE')).toBe(true);
      expect(statement('SELECT "email", "name", "emailVerified"')).toContain(
        'FOR UPDATE',
      );
    });

    it('orden de bloqueos al confirmar: PRIMERO la cuenta (user), DESPUÉS el pendiente (igual que la anonimización); el token se resuelve a su cuenta sin bloquear', async () => {
      await request();
      await service.confirm(tokenOf(confirmationUrl()), headers);

      const order = db.statements.filter(
        (sql) =>
          sql.startsWith('SELECT "userId" FROM "pending_email_changes"') ||
          sql.startsWith('SELECT "email", "name", "emailVerified"') ||
          sql.startsWith('SELECT "userId", "newEmail" FROM'),
      );
      expect(order.map((sql) => sql.slice(0, 40))).toEqual([
        'SELECT "userId" FROM "pending_email_chan',
        'SELECT "email", "name", "emailVerified",',
        'SELECT "userId", "newEmail" FROM "pendin',
      ]);
      expect(order[0]).not.toContain('FOR UPDATE');
      expect(order[1].endsWith('FOR UPDATE')).toBe(true);
      expect(order[2].endsWith('FOR UPDATE')).toBe(true);
    });

    it('la comprobación de dirección tomada mira TODAS las cuentas (también deshabilitadas) y, al confirmar, excluye a la propia', async () => {
      await request('libre@example.com');
      await service.confirm(tokenOf(confirmationUrl()), headers);

      const atRequest = statement(
        'SELECT 1 AS "taken" FROM "user" WHERE lower("email") = $1 LIMIT 1',
      );
      expect(atRequest).not.toContain('deletedAt');
      expect(atRequest).not.toContain('anonymizedAt');
      expect(
        db.statements.find((sql) => sql.includes('AND "id" <> $2')),
      ).toBeDefined();
    });

    it('pedir revisa que la cuenta no esté deshabilitada ni anonimizada, y reemplaza con ON CONFLICT sobre la cuenta', async () => {
      await request();

      expect(
        statement('SELECT "email", "name", ("emailVerified" OR'),
      ).toContain('"deletedAt" IS NULL AND "anonymizedAt" IS NULL');
      const insert = statement('INSERT INTO "pending_email_changes"');
      expect(insert).toContain('ON CONFLICT ("userId") DO UPDATE');
      expect(insert).toContain('"tokenHash" = EXCLUDED."tokenHash"');
    });

    it('al confirmar se borran solo los enlaces de restablecimiento de ESA cuenta y el correo queda confirmado', async () => {
      await request();
      await service.confirm(tokenOf(confirmationUrl()), headers);

      const del = statement('DELETE FROM "verification"');
      expect(del).toContain('"value" = $1');
      expect(del).toContain('"identifier" LIKE \'reset-password:%\'');
      const update = statement('UPDATE "user" SET "email" = $1');
      expect(update).toContain('"emailVerified" = true');
      expect(update).toContain('WHERE "id" = $2');
    });
  });

  describe('hashEmailChangeToken', () => {
    it('es SHA-256 hex (64 caracteres) y determinista', () => {
      expect(hashEmailChangeToken('abc')).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
    });
  });
});
