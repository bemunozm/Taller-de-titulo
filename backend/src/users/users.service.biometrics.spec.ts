import type { ConfigService } from '@nestjs/config';
import type { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Repository } from 'typeorm';
import type { Family } from '../families/entities/family.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import type { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import type { Role } from '../roles/entities/role.entity';
import type { MediaService } from '../storage/media.service';
import type { User } from './entities/user.entity';
import { UsersService } from './users.service';
import type { MailService } from '../mail/mail.service';

const USER_ID = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const ACTOR_ID = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const PHOTO_KEY = `users/${USER_ID}/face/00000000-0000-4000-8000-000000000001.jpg`;
const DISABLED_AT = new Date('2026-08-01T00:00:00Z');

/**
 * Biometría al deshabilitar y al anonimizar una cuenta: el consentimiento se
 * revoca y las poses se purgan en la MISMA transacción donde ya ocurre lo
 * demás; el recorte de R2 se borra al confirmar.
 */
describe('UsersService — biometría al deshabilitar y anonimizar', () => {
  let order: string[];
  let managerQuery: jest.Mock<Promise<unknown>, [string, unknown[]?]>;
  let deleteImages: jest.Mock;
  let rootQuery: jest.Mock;
  let service: UsersService;
  let failTransaction: boolean;

  beforeEach(() => {
    order = [];
    failTransaction = false;
    deleteImages = jest.fn((keys: string[]) => {
      void keys;
      order.push('r2-delete');
      return Promise.resolve({ deleted: [PHOTO_KEY], failed: [] });
    });
    managerQuery = jest.fn((sql: string) => {
      if (
        sql.includes('FROM "biometric_consents"') &&
        sql.includes('FOR UPDATE')
      ) {
        order.push('lock-consents');
        return Promise.resolve([]);
      }
      if (sql.startsWith('SELECT "deletedAt"')) {
        order.push('lock-user');
        return Promise.resolve([{ deletedAt: DISABLED_AT, email: 'a@b.cl' }]);
      }
      if (sql.includes('"face_enrollments"') && sql.includes('WITH purged')) {
        order.push('purge-poses');
        return Promise.resolve([{ id: 'e-1', photoKey: PHOTO_KEY }]);
      }
      if (sql.includes('WITH revoked')) {
        order.push('revoke-consent');
        return Promise.resolve([{ id: 'c-1' }]);
      }
      if (sql.startsWith('SELECT "deletedAt"')) {
        return Promise.resolve([{ deletedAt: DISABLED_AT, email: 'a@b.cl' }]);
      }
      return Promise.resolve([]);
    });
    rootQuery = jest.fn().mockResolvedValue([]);
    const manager = {
      query: managerQuery,
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      getRepository: () => ({
        softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      }),
    };
    const userRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: USER_ID,
        deletedAt: DISABLED_AT,
        anonymizedAt: null,
        profilePictureKey: null,
      }),
      manager: {
        query: rootQuery,
        transaction: jest.fn(
          async (work: (m: typeof manager) => Promise<unknown>) => {
            const result = await work(manager);
            if (failTransaction) throw new Error('rollback');
            order.push('commit');
            return result;
          },
        ),
      },
    };
    service = new UsersService(
      userRepository as unknown as Repository<User>,
      {} as Repository<Role>,
      {} as Repository<Family>,
      { get: jest.fn() } as unknown as ConfigService,
      {
        instance: {
          $context: Promise.resolve({
            internalAdapter: {
              deleteUserSessions: jest.fn().mockResolvedValue(undefined),
            },
          }),
        },
      } as unknown as BetterAuthService,
      {} as OrganizationMembershipService,
      { deleteImages, deleteImage: jest.fn() } as unknown as MediaService,
      { notify: jest.fn() } as unknown as NotificationsService,
      {
        accountDisabled: jest.fn(),
        accountEnabled: jest.fn(),
        accountEmailChanged: jest.fn(),
      } as unknown as MailService,
    );
  });

  it('deshabilitar: revoca el consentimiento (account_disabled, con el actor) y purga las poses DENTRO de la transacción; el recorte se borra después', async () => {
    await service.disable(USER_ID, ACTOR_ID);

    expect(order).toEqual([
      'lock-consents',
      'purge-poses',
      'revoke-consent',
      'commit',
      'r2-delete',
    ]);
    const revoke = managerQuery.mock.calls.find(([sql]) =>
      sql.includes('WITH revoked'),
    );
    expect(revoke?.[1]).toEqual([
      [USER_ID],
      ACTOR_ID,
      'account_disabled',
      null,
    ]);
    expect(deleteImages).toHaveBeenCalledWith([PHOTO_KEY]);
    // Tras borrar el objeto, la fila queda sin clave y con purgedAt.
    expect(rootQuery).toHaveBeenCalledWith(
      expect.stringContaining('"photoKey" = NULL, "purgedAt" = now()'),
      [['e-1'], [PHOTO_KEY]],
    );
  });

  it('deshabilitar: si la transacción se deshace NO se borra nada en R2', async () => {
    failTransaction = true;

    await expect(service.disable(USER_ID, ACTOR_ID)).rejects.toBeDefined();

    expect(deleteImages).not.toHaveBeenCalled();
    // Solo la lectura del estado de activación (aviso por correo): nada se escribe.
    expect(rootQuery).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\s*(UPDATE|DELETE|INSERT)/i),
      expect.anything(),
    );
  });

  it('deshabilitar: si R2 falla, la cuenta queda deshabilitada y la fila conserva la clave para el barrido', async () => {
    deleteImages.mockResolvedValue({ deleted: [], failed: [PHOTO_KEY] });

    await expect(service.disable(USER_ID, ACTOR_ID)).resolves.toMatchObject({
      message: 'Usuario deshabilitado exitosamente',
    });

    expect(rootQuery).not.toHaveBeenCalledWith(
      expect.stringContaining('"photoKey" = NULL'),
      expect.anything(),
    );
  });

  it('anonimizar: repite la purga (erasure, sin actor) en la misma transacción y borra el recorte al confirmar', async () => {
    await service.anonymizeDisabledUser(USER_ID, { keepPictures: false });

    // Orden de bloqueo: el consentimiento ANTES que la fila de la persona (igual que una subida).
    expect(order.slice(0, 2)).toEqual(['lock-consents', 'lock-user']);
    expect(order.slice(2)).toEqual([
      'lock-consents',
      'purge-poses',
      'revoke-consent',
      'commit',
      'r2-delete',
    ]);
    const revoke = managerQuery.mock.calls.find(([sql]) =>
      sql.includes('WITH revoked'),
    );
    expect(revoke?.[1]).toEqual([[USER_ID], null, 'erasure', null]);
  });

  describe('edad que baja de 18', () => {
    function underageService() {
      const saved: Array<{ age?: number }> = [];
      const manager = {
        query: managerQuery,
        getRepository: () => ({
          save: jest.fn((user: { age?: number }) => {
            order.push('save-user');
            saved.push(user);
            return Promise.resolve(user);
          }),
        }),
      };
      const plainSave = jest.fn((user: { age?: number }) => {
        order.push('plain-save');
        return Promise.resolve(user);
      });
      const userRepository = {
        save: plainSave,
        findOne: jest
          .fn()
          .mockResolvedValue({ id: USER_ID, age: 40, email: 'a@b.cl' }),
        manager: {
          query: rootQuery,
          transaction: jest.fn(
            async (work: (m: typeof manager) => Promise<unknown>) => {
              const result = await work(manager);
              order.push('commit');
              return result;
            },
          ),
        },
      };
      const svc = new UsersService(
        userRepository as unknown as Repository<User>,
        {} as Repository<Role>,
        {} as Repository<Family>,
        { get: jest.fn() } as unknown as ConfigService,
        {} as unknown as BetterAuthService,
        {} as OrganizationMembershipService,
        { deleteImages, deleteImage: jest.fn() } as unknown as MediaService,
        { notify: jest.fn() } as unknown as NotificationsService,
        {
          accountDisabled: jest.fn(),
          accountEnabled: jest.fn(),
          accountEmailChanged: jest.fn(),
        } as unknown as MailService,
      );
      return { svc, plainSave };
    }

    it('guardar el perfil con edad < 18 revoca (underage) y purga en la MISMA transacción; el recorte se borra después', async () => {
      const { svc, plainSave } = underageService();

      await svc.save({ id: USER_ID, age: 17 } as User);

      expect(plainSave).not.toHaveBeenCalled();
      expect(order).toEqual([
        'save-user',
        'lock-consents',
        'purge-poses',
        'revoke-consent',
        'commit',
        'r2-delete',
      ]);
      const revoke = managerQuery.mock.calls.find(([sql]) =>
        sql.includes('WITH revoked'),
      );
      expect(revoke?.[1]).toEqual([[USER_ID], null, 'underage', null]);
    });

    it('la edición por administración con edad < 18 hace lo mismo', async () => {
      const { svc } = underageService();

      await svc.update(USER_ID, { age: 16 });

      expect(order).toEqual([
        'save-user',
        'lock-consents',
        'purge-poses',
        'revoke-consent',
        'commit',
        'r2-delete',
      ]);
    });

    it('con 18 o más (o sin cambiar la edad) no toca la biometría', async () => {
      const { svc, plainSave } = underageService();

      await svc.save({ id: USER_ID, age: 18 } as User);
      await svc.save({ id: USER_ID, age: null } as unknown as User);
      await svc.save({ id: USER_ID } as User);

      expect(plainSave).toHaveBeenCalledTimes(3);
      expect(order).not.toContain('revoke-consent');
      expect(deleteImages).not.toHaveBeenCalled();
    });
  });
});
