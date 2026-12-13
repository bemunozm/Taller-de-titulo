import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Repository } from 'typeorm';
import type { Family } from '../families/entities/family.entity';
import type { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import type { Role } from '../roles/entities/role.entity';
import type { MediaService } from '../storage/media.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { CreateAccountByAdminDto } from './dto/create-account-by-admin.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User, userStatusOf } from './entities/user.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from './users.service';
import type { MailService } from '../mail/mail.service';

const SUPER_ADMIN: TenantActor = {
  userId: 'root',
  organizationId: null,
  isSuperAdmin: true,
  permissionNames: new Set<string>(),
  familyId: null,
};

describe('Ciclo de vida de las cuentas', () => {
  let userRepository: {
    findOne: jest.Mock;
    update: jest.Mock;
    softDelete: jest.Mock;
    manager: { query: jest.Mock };
  };
  let requestPasswordReset: jest.Mock;
  let service: UsersService;

  beforeEach(() => {
    userRepository = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
      // sendActivationEmail invalida los enlaces anteriores (DELETE en verification).
      manager: { query: jest.fn().mockResolvedValue([]) },
    };
    requestPasswordReset = jest.fn().mockResolvedValue({ status: true });
    service = new UsersService(
      userRepository as unknown as Repository<User>,
      {} as Repository<Role>,
      {} as Repository<Family>,
      { get: () => 'http://localhost:5173' } as unknown as ConfigService,
      {
        api: { requestPasswordReset },
        instance: { $context: Promise.resolve({}) },
      } as unknown as BetterAuthService,
      {} as OrganizationMembershipService,
      {} as MediaService,
      {
        notify: jest.fn().mockResolvedValue([]),
      } as unknown as NotificationsService,
      {
        accountDisabled: jest.fn(),
        accountEnabled: jest.fn(),
        accountEmailChanged: jest.fn(),
      } as unknown as MailService,
    );
  });

  describe('userStatusOf', () => {
    const base = { emailVerified: false, deletedAt: null, anonymizedAt: null };
    it.each([
      [{ ...base }, 'pending'],
      [{ ...base, emailVerified: true }, 'active'],
      [{ ...base, emailVerified: true, deletedAt: new Date() }, 'disabled'],
      [
        {
          ...base,
          deletedAt: new Date(),
          anonymizedAt: new Date(),
        },
        'anonymized',
      ],
    ])('%j -> %s', (user, expected) => {
      expect(userStatusOf(user as unknown as User)).toBe(expected);
    });

    it('sin emailVerified (carga parcial) no inventa un estado; toJSON lo omite', () => {
      expect(userStatusOf({} as User)).toBeNull();
      const partial = Object.assign(new User(), { id: 'u', name: 'N' });
      expect(partial.toJSON()).not.toHaveProperty('status');
      const full = new User();
      Object.assign(full, {
        id: 'u',
        emailVerified: true,
        deletedAt: null,
        anonymizedAt: null,
      });
      expect(full.toJSON()).toMatchObject({
        emailVerified: true,
        status: 'active',
      });
    });
  });

  describe('sendActivationEmail', () => {
    it('éxito: true y guarda activationEmailSentAt', async () => {
      await expect(
        service.sendActivationEmail({ id: 'u-1', email: 'a@x.cl' }),
      ).resolves.toBe(true);
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u-1' },
        { activationEmailSentAt: expect.any(Date) as Date },
      );
    });

    it('el enlace de activación apunta a /auth/new-password con intent=activate (la recuperación no lo lleva)', async () => {
      await service.sendActivationEmail({ id: 'u-1', email: 'a@x.cl' });

      expect(requestPasswordReset).toHaveBeenCalledWith({
        body: {
          email: 'a@x.cl',
          redirectTo: 'http://localhost:5173/auth/new-password?intent=activate',
        },
      });
    });

    it('fallo de better-auth: false (no lanza) y no guarda la fecha', async () => {
      requestPasswordReset.mockRejectedValue(new Error('smtp'));
      await expect(
        service.sendActivationEmail({ id: 'u-1', email: 'a@x.cl' }),
      ).resolves.toBe(false);
      expect(userRepository.update).not.toHaveBeenCalled();
    });
  });

  describe('resendActivationForActor', () => {
    const pending = (extra: Partial<User> = {}): User =>
      ({
        id: 'u-1',
        email: 'a@x.cl',
        emailVerified: false,
        deletedAt: null,
        anonymizedAt: null,
        activationEmailSentAt: null,
        roles: [],
        ...extra,
      }) as User;

    it('cuenta pendiente: reenvía y guarda la fecha', async () => {
      userRepository.findOne.mockResolvedValue(pending());
      await expect(
        service.resendActivationForActor('u-1', SUPER_ADMIN),
      ).resolves.toMatchObject({ activationEmailSent: true });
      expect(requestPasswordReset).toHaveBeenCalledTimes(1);
      expect(userRepository.update).toHaveBeenCalled();
    });

    it('cuenta ya activa -> 409 sin enviar', async () => {
      userRepository.findOne.mockResolvedValue(
        pending({ emailVerified: true }),
      );
      await expect(
        service.resendActivationForActor('u-1', SUPER_ADMIN),
      ).rejects.toThrow(ConflictException);
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('cuenta deshabilitada o anonimizada -> 409', async () => {
      userRepository.findOne.mockResolvedValue(
        pending({ deletedAt: new Date() }),
      );
      await expect(
        service.resendActivationForActor('u-1', SUPER_ADMIN),
      ).rejects.toThrow(ConflictException);
    });

    it('menos de 60 s desde el último envío -> 429', async () => {
      userRepository.findOne.mockResolvedValue(
        pending({ activationEmailSentAt: new Date(Date.now() - 5_000) }),
      );
      const error: unknown = await service
        .resendActivationForActor('u-1', SUPER_ADMIN)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('pasados los 60 s se permite de nuevo', async () => {
      userRepository.findOne.mockResolvedValue(
        pending({ activationEmailSentAt: new Date(Date.now() - 61_000) }),
      );
      await expect(
        service.resendActivationForActor('u-1', SUPER_ADMIN),
      ).resolves.toBeDefined();
    });

    it('si el envío falla -> 503 y no guarda la fecha', async () => {
      userRepository.findOne.mockResolvedValue(pending());
      requestPasswordReset.mockRejectedValue(new Error('smtp'));
      await expect(
        service.resendActivationForActor('u-1', SUPER_ADMIN),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('cuenta inexistente -> 404', async () => {
      userRepository.findOne.mockResolvedValue(null);
      await expect(
        service.resendActivationForActor('nadie', SUPER_ADMIN),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('DTO de usuarios', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const validate = <T>(
      metatype: new () => T,
      body: Record<string, unknown>,
    ): Promise<unknown> => pipe.transform(body, { type: 'body', metatype });

    it('UpdateUserDto: phone, age y familyId aceptan null (vaciar)', async () => {
      await expect(
        validate(UpdateUserDto, { phone: null, age: null, familyId: null }),
      ).resolves.toMatchObject({ phone: null, age: null, familyId: null });
      await expect(
        validate(UpdateUserDto, { familyId: '' }),
      ).resolves.toMatchObject({ familyId: '' });
    });

    it.each([15, 101, 30.5, '30'])('edad %p -> 400', async (age) => {
      await expect(validate(UpdateUserDto, { age })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('límites de edad 16 y 100 válidos; teléfono de más de 15 -> 400', async () => {
      await expect(validate(UpdateUserDto, { age: 16 })).resolves.toBeDefined();
      await expect(
        validate(UpdateUserDto, { age: 100 }),
      ).resolves.toBeDefined();
      await expect(
        validate(UpdateUserDto, { phone: '1'.repeat(16) }),
      ).rejects.toThrow(BadRequestException);
    });

    it('CreateAccountByAdminDto: edad entera entre 16 y 100', async () => {
      const base = {
        rut: '12345678-5',
        name: 'Ana',
        email: 'ana@x.cl',
      };
      await expect(
        validate(CreateAccountByAdminDto, { ...base, age: 12 }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(CreateAccountByAdminDto, { ...base, age: 40 }),
      ).resolves.toBeDefined();
    });
  });
});
