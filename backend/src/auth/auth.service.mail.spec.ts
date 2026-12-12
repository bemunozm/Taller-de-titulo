import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { Logger, NotFoundException } from '@nestjs/common';
import { APIError as BetterAuthAPIError } from 'better-auth/api';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { StorageService } from '../storage/storage.service';
import { MediaService } from '../storage/media.service';
import { MailService } from '../mail/mail.service';
import type { MailSender, OutgoingMail } from '../mail/mail.types';
import {
  createMockRepository,
  type MockRepository,
} from '../test-utils/mock-repository';
import { User } from '../users/entities/user.entity';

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
  const notifyEmailChanged = jest.fn().mockResolvedValue(undefined);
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
            notifyEmailChanged,
            findByEmail,
          },
        },
        { provide: StorageService, useValue: {} },
        { provide: MediaService, useValue: {} },
        { provide: ConfigService, useValue: config },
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

    it('si el cambio falla (contraseña actual incorrecta) no se envía nada', async () => {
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

  describe('updateProfile (cambio del correo propio)', () => {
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
      findByEmail.mockResolvedValue(null);
      return user;
    }

    it('delega los correos (aviso al anterior y confirmación neutra al nuevo) DESPUÉS de guardar, como cambio propio', async () => {
      arrangeUser();

      await service.updateProfile('u-1', { email: 'Nuevo@Example.com' });
      await flush();

      expect(notifyEmailChanged).toHaveBeenCalledTimes(1);
      expect(notifyEmailChanged).toHaveBeenCalledWith({
        userId: 'u-1',
        previousEmail: 'viejo@example.com',
        newEmail: 'nuevo@example.com',
        name: 'Ana Rojas',
        previousWasConfirmed: true,
        by: 'self',
      });
      expect(save.mock.invocationCallOrder[0]).toBeLessThan(
        notifyEmailChanged.mock.invocationCallOrder[0],
      );
      // El perfil NO desmarca la verificación (ver docs/modulos/correos.md).
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ emailVerified: true }),
      );
    });

    it('la dirección anterior cuenta como confirmada si la cuenta tiene activatedAt aunque emailVerified sea false', async () => {
      arrangeUser({ emailVerified: false, activatedAt: new Date() });

      await service.updateProfile('u-1', { email: 'nuevo@example.com' });

      expect(notifyEmailChanged).toHaveBeenCalledWith(
        expect.objectContaining({ previousWasConfirmed: true }),
      );
    });

    it('una cuenta sin confirmar ni activar: previousWasConfirmed es false', async () => {
      arrangeUser({ emailVerified: false, activatedAt: null });

      await service.updateProfile('u-1', { email: 'nuevo@example.com' });

      expect(notifyEmailChanged).toHaveBeenCalledWith(
        expect.objectContaining({ previousWasConfirmed: false }),
      );
    });

    it('si no cambia el correo (solo el nombre, o el mismo en otra capitalización) no se envía nada', async () => {
      arrangeUser();

      await service.updateProfile('u-1', { name: 'Ana María' });
      await service.updateProfile('u-1', { email: 'VIEJO@example.com' });
      await flush();

      expect(notifyEmailChanged).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('si guardar falla, no se envía nada', async () => {
      arrangeUser();
      save.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.updateProfile('u-1', { email: 'nuevo@example.com' }),
      ).rejects.toThrow();
      await flush();

      expect(notifyEmailChanged).not.toHaveBeenCalled();
    });

    it('el cambio no espera a los correos', async () => {
      arrangeUser();
      notifyEmailChanged.mockReturnValue(new Promise(() => undefined));

      await expect(
        service.updateProfile('u-1', { email: 'nuevo@example.com' }),
      ).resolves.toBe('Perfil actualizado correctamente');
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
