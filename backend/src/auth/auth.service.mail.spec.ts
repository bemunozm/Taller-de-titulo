import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import {
  BadRequestException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { APIError as BetterAuthAPIError } from 'better-auth/api';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { StorageService } from '../storage/storage.service';
import { MediaService } from '../storage/media.service';
import { MailService } from '../mail/mail.service';
import { AccountAttemptsService } from './account-attempts.service';
import { InMemoryAccountAttempts } from '../test-utils/in-memory-account-attempts';
import type { MailSender, OutgoingMail } from '../mail/mail.types';
import {
  createMockRepository,
  type MockRepository,
} from '../test-utils/mock-repository';
import { User } from '../users/entities/user.entity';
import { OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE } from './email-change.constants';

/**
 * Avisos por correo de AuthService: se envían DESPUÉS de la operación, no se
 * envían si la operación falla y un correo que falla no rompe la operación.
 * Usa el `MailService` REAL con un remitente falso, para cubrir también que un
 * SMTP caído no llega al flujo.
 */
describe('AuthService · avisos por correo', () => {
  const betterAuth = {
    api: {
      resetPassword: jest.fn(),
      changePassword: jest.fn(),
      sendVerificationEmail: jest.fn(),
    },
  };
  const dataSource = { query: jest.fn() };
  const findOne = jest.fn();
  const save = jest.fn();
  const purgePendingResetTokens = jest.fn();
  const clearPendingEmailChange = jest.fn().mockResolvedValue(undefined);
  const findByEmail = jest.fn();
  const managerQuery = jest.fn();
  const send = jest.fn<Promise<void>, [OutgoingMail]>();
  let service: AuthService;
  let userRepository: MockRepository<User>;

  const flush = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const sent = (): OutgoingMail[] => send.mock.calls.map(([mail]) => mail);

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const sender: MailSender = { send };
    const config = {
      get: (key: string): string | undefined =>
        key === 'FRONTEND_URL' ? 'https://vigilia.example' : undefined,
    } as unknown as ConfigService;
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: UsersService,
          useValue: {
            findOne,
            save,
            purgePendingResetTokens,
            clearPendingEmailChange,
            findByEmail,
          },
        },
        { provide: StorageService, useValue: {} },
        { provide: MediaService, useValue: {} },
        { provide: ConfigService, useValue: config },
        {
          provide: AccountAttemptsService,
          useValue: new InMemoryAccountAttempts(),
        },
        { provide: BetterAuthService, useValue: betterAuth },
        {
          provide: getRepositoryToken(User),
          useValue: createMockRepository<User>(),
        },
        { provide: getDataSourceToken(), useValue: dataSource },
        {
          provide: MailService,
          useValue: new MailService(sender, config, dataSource as never),
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    userRepository = module.get<MockRepository<User>>(getRepositoryToken(User));
    Object.assign(userRepository, { manager: { query: managerQuery } });
    jest.clearAllMocks();
    send.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('updatePasswordWithToken (restablecer por enlace)', () => {
    const dto = { token: 'tok-1', password: 'Nueva-clave-1' };

    function arrange(hadPassword: boolean): void {
      userRepository.findOne.mockResolvedValue({
        id: 'u-1',
        deletedAt: null,
        email: 'ana@example.com',
        name: 'Ana Rojas',
      });
      userRepository.update.mockResolvedValue({ affected: 1 });
      betterAuth.api.resetPassword.mockResolvedValue({ status: true });
      managerQuery.mockImplementation((sql: string) =>
        Promise.resolve(
          sql.includes('FROM verification')
            ? [{ value: 'u-1' }]
            : [{ exists: hadPassword }],
        ),
      );
    }

    it('avisa "Tu contraseña cambió" DESPUÉS de restablecerla (cuenta que ya tenía contraseña)', async () => {
      arrange(true);

      await service.updatePasswordWithToken(dto);
      await flush();

      const [mail] = sent();
      expect(sent()).toHaveLength(1);
      expect(mail.to).toBe('ana@example.com');
      expect(mail.subject).toBe('Tu contraseña cambió');
      expect(
        betterAuth.api.resetPassword.mock.invocationCallOrder[0],
      ).toBeLessThan(send.mock.invocationCallOrder[0]);
    });

    it('restablecer la contraseña CANCELA el cambio de correo pendiente de la cuenta', async () => {
      arrange(true);

      await service.updatePasswordWithToken(dto);

      expect(clearPendingEmailChange).toHaveBeenCalledWith('u-1');
    });

    it('si restablecer falla, el cambio de correo pendiente se conserva', async () => {
      arrange(true);
      betterAuth.api.resetPassword.mockRejectedValue(
        new BetterAuthAPIError('BAD_REQUEST'),
      );

      await expect(service.updatePasswordWithToken(dto)).rejects.toThrow();

      expect(clearPendingEmailChange).not.toHaveBeenCalled();
    });

    it('activar una cuenta nueva (primera contraseña) no manda el aviso de cambio', async () => {
      arrange(false);

      await service.updatePasswordWithToken(dto);
      await flush();

      expect(send).not.toHaveBeenCalled();
    });

    it('si restablecer falla, no se envía nada', async () => {
      arrange(true);
      betterAuth.api.resetPassword.mockRejectedValue(
        new BetterAuthAPIError('BAD_REQUEST'),
      );

      await expect(service.updatePasswordWithToken(dto)).rejects.toThrow(
        NotFoundException,
      );
      await flush();

      expect(send).not.toHaveBeenCalled();
    });

    it('un SMTP caído no hace fallar el restablecimiento', async () => {
      arrange(true);
      send.mockRejectedValue(new Error('connect ECONNREFUSED'));

      await expect(service.updatePasswordWithToken(dto)).resolves.toContain(
        'Contraseña actualizada',
      );
      await flush();

      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateCurrentUserPassword (cambio con sesión)', () => {
    const dto = { current_password: 'actual-123', password: 'nueva-12345' };
    const headers = new Headers({ cookie: 'better-auth.session_token=abc' });

    beforeEach(() => {
      dataSource.query.mockResolvedValue([
        { email: 'ana@example.com', name: 'Ana Rojas' },
      ]);
    });

    it('avisa al correo de la cuenta DESPUÉS de cambiar la contraseña', async () => {
      betterAuth.api.changePassword.mockResolvedValue({
        headers: new Headers(),
        response: {},
      });

      await service.updateCurrentUserPassword(dto, headers, 'u-1');
      await flush();

      const [mail] = sent();
      expect(mail.to).toBe('ana@example.com');
      expect(mail.subject).toBe('Tu contraseña cambió');
      expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), [
        'u-1',
      ]);
    });

    it('cambiar la contraseña CANCELA el cambio de correo pendiente de la cuenta', async () => {
      betterAuth.api.changePassword.mockResolvedValue({
        headers: new Headers(),
        response: {},
      });

      await service.updateCurrentUserPassword(dto, headers, 'u-1');

      expect(clearPendingEmailChange).toHaveBeenCalledWith('u-1');
    });

    it('si el cambio falla (contraseña actual incorrecta) no se envía nada ni se cancela el cambio de correo', async () => {
      betterAuth.api.changePassword.mockRejectedValue(
        new BetterAuthAPIError('BAD_REQUEST', {
          code: 'INVALID_PASSWORD',
          message: 'INVALID_PASSWORD',
        }),
      );

      await expect(
        service.updateCurrentUserPassword(dto, headers, 'u-1'),
      ).rejects.toThrow();
      await flush();

      expect(send).not.toHaveBeenCalled();
      expect(clearPendingEmailChange).not.toHaveBeenCalled();
    });

    it('un SMTP caído no hace fallar el cambio de contraseña', async () => {
      betterAuth.api.changePassword.mockResolvedValue({
        headers: new Headers(),
        response: {},
      });
      send.mockRejectedValue(new Error('SMTP down'));

      await expect(
        service.updateCurrentUserPassword(dto, headers, 'u-1'),
      ).resolves.toEqual(
        expect.objectContaining({
          message: 'El password se modificó correctamente',
        }),
      );
      await flush();
    });
  });

  describe('updateProfile: el correo propio ya NO se cambia por acá', () => {
    function arrangeUser(extra: Partial<User> = {}): User {
      const user = {
        id: 'u-1',
        email: 'viejo@example.com',
        name: 'Ana Rojas',
        emailVerified: true,
        activatedAt: null,
        ...extra,
      } as User;
      findOne.mockResolvedValue(user);
      return user;
    }

    it('un correo distinto del actual responde 400 con el mensaje claro y no guarda NADA ni envía correos', async () => {
      arrangeUser();

      const attempt = service.updateProfile('u-1', {
        name: 'Otro nombre',
        email: 'Nuevo@Example.com',
      });

      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(
        OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE,
      );
      await flush();
      expect(save).not.toHaveBeenCalled();
      expect(clearPendingEmailChange).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('ya no revela si la dirección tiene cuenta: no consulta findByEmail ni responde 409', async () => {
      arrangeUser();
      findByEmail.mockResolvedValue({ id: 'otra-cuenta' });

      await expect(
        service.updateProfile('u-1', { email: 'ocupado@example.com' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(findByEmail).not.toHaveBeenCalled();
    });

    it('el mismo correo (otra capitalización o espacios) y los demás campos se guardan como siempre', async () => {
      const user = arrangeUser();

      await expect(
        service.updateProfile('u-1', {
          name: 'Ana María',
          email: ' VIEJO@example.com ',
          phone: '+56911112222',
          age: 31,
        }),
      ).resolves.toBe('Perfil actualizado correctamente');
      await flush();

      expect(save).toHaveBeenCalledTimes(1);
      expect(user).toEqual(
        expect.objectContaining({
          name: 'Ana María',
          phone: '+56911112222',
          age: 31,
          email: 'viejo@example.com',
          emailVerified: true,
        }),
      );
      expect(send).not.toHaveBeenCalled();
    });

    it('solo el nombre: se guarda y no se toca el correo', async () => {
      const user = arrangeUser();

      await service.updateProfile('u-1', { name: 'Ana María' });

      expect(save).toHaveBeenCalledWith(user);
      expect(user.email).toBe('viejo@example.com');
    });

    it('si guardar falla, 500 y sin correos', async () => {
      arrangeUser();
      save.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.updateProfile('u-1', { name: 'Nuevo' }),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
      await flush();

      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('requestConfirmationCode (público): misma duración exista o no la cuenta', () => {
    const dto = { email: 'ana@example.com' };

    beforeEach(() => {
      jest.useFakeTimers();
      betterAuth.api.sendVerificationEmail.mockResolvedValue({ status: true });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** Cuánto tarda (en tiempo simulado) hasta que la promesa resuelve. */
    async function elapsedUntilSettled(
      work: Promise<unknown>,
    ): Promise<number> {
      let settled = false;
      void work.then(() => {
        settled = true;
      });
      let elapsed = 0;
      while (!settled && elapsed < 5000) {
        await jest.advanceTimersByTimeAsync(10);
        elapsed += 10;
      }
      return elapsed;
    }

    it('cuenta inexistente o ya confirmada: espera el mismo piso de 500 ms que better-auth (no se distingue por el tiempo)', async () => {
      findByEmail.mockResolvedValueOnce(null);
      const unknown = await elapsedUntilSettled(
        service.requestConfirmationCode(dto),
      );
      findByEmail.mockResolvedValueOnce({
        email: dto.email,
        emailVerified: true,
      });
      const confirmed = await elapsedUntilSettled(
        service.requestConfirmationCode(dto),
      );

      expect(unknown).toBeGreaterThanOrEqual(500);
      expect(confirmed).toBeGreaterThanOrEqual(500);
      expect(betterAuth.api.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('cuenta pendiente: better-auth aplica su propio piso de 500 ms y responde lo mismo', async () => {
      findByEmail.mockResolvedValueOnce({
        email: dto.email,
        emailVerified: false,
      });

      const message = await service.requestConfirmationCode(dto);

      expect(message).toContain('Si existe una cuenta pendiente');
      expect(betterAuth.api.sendVerificationEmail).toHaveBeenCalledTimes(1);
    });
  });
});
