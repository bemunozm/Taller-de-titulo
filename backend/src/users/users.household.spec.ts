import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { FindOperator, Repository } from 'typeorm';
import {
  currentActivationInviter,
  markActivationEmailFailed,
} from '../auth/activation-email-context';
import type { Family } from '../families/entities/family.entity';
import type { Role } from '../roles/entities/role.entity';
import type { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import type { MediaService } from '../storage/media.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import {
  createMockRepository,
  type MockRepository,
} from '../test-utils/mock-repository';
import type { User } from './entities/user.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import { CURRENT_PRIVACY_POLICY_VERSION } from '../privacy/privacy-policy-version';
import { CURRENT_TERMS_VERSION } from '../privacy/terms-version';
import {
  HOUSEHOLD_RESEND_TOTAL_LIMIT,
  HOUSEHOLD_RESEND_WINDOW_LIMIT,
  UsersService,
} from './users.service';
import type { MailService } from '../mail/mail.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const FAMILY_ID = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const HEAD = { id: 'head-1', name: 'Rosa Titular' };

function makeRole(id: string, name: string, permissions: string[]): Role {
  return {
    id,
    name,
    permissions: permissions.map((permissionName) => ({
      name: permissionName,
    })),
  } as Role;
}

const RESIDENT_ROLE = makeRole('role-residente', 'Residente', [
  'visits.read',
  'families.invite-own-member',
]);
const ADMIN_ROLE = makeRole('role-admin', 'Administrador', ['users.create']);

const ADMIN: TenantActor = {
  userId: 'admin-a',
  organizationId: ORG_A,
  isSuperAdmin: false,
  permissionNames: new Set([
    'users.create',
    'visits.read',
    'families.invite-own-member',
  ]),
};

const ACCOUNT = {
  rut: '11222333-4',
  name: 'Pedro',
  email: 'pedro@correo.cl',
};

describe('UsersService — hogar y onboarding', () => {
  let userRepository: MockRepository<User> & {
    manager: { query: jest.Mock; transaction: jest.Mock };
  };
  let roleRepository: MockRepository<Role>;
  let familyRepository: MockRepository<Family>;
  let membership: { addMember: jest.Mock; organizationExists: jest.Mock };
  let requestPasswordReset: jest.Mock;
  let managerQuery: jest.Mock;
  let service: UsersService;
  let inviterSeenByMailer: ReturnType<typeof currentActivationInviter>;
  let loggedFamilyRow: { id: string; organizationId: string | null };

  beforeEach(() => {
    loggedFamilyRow = { id: FAMILY_ID, organizationId: ORG_A };
    managerQuery = jest.fn((sql: string) => {
      if (sql.includes('FROM "organization"')) {
        return Promise.resolve([{ name: 'Condominio San Lorenzo' }]);
      }
      if (sql.includes('SELECT "headUserId"')) {
        return Promise.resolve([{ headUserId: 'previous-head' }]);
      }
      return Promise.resolve([]);
    });
    userRepository = Object.assign(createMockRepository<User>(), {
      manager: {
        query: managerQuery,
        transaction: jest.fn(
          (
            work: (manager: {
              query: jest.Mock;
              getRepository: () => unknown;
            }) => Promise<unknown>,
          ) =>
            work({
              query: managerQuery,
              getRepository: () => userRepository,
            }),
        ),
      },
    });
    userRepository.create.mockImplementation((data: Partial<User>) => ({
      ...data,
    }));
    userRepository.save.mockImplementation((user: Partial<User>) =>
      Promise.resolve({ id: 'new-user', ...user }),
    );
    userRepository.findOne.mockResolvedValue(null);
    userRepository.count.mockResolvedValue(1);
    userRepository.delete.mockResolvedValue({ affected: 1 });
    userRepository.update.mockResolvedValue({ affected: 1 });

    roleRepository = createMockRepository<Role>();
    roleRepository.find.mockImplementation((options: { where: unknown }) => {
      const ids = (options.where as { id: FindOperator<string[]> }).id.value;
      return Promise.resolve(
        [RESIDENT_ROLE, ADMIN_ROLE].filter((role) => ids.includes(role.id)),
      );
    });
    roleRepository.findOne.mockResolvedValue(RESIDENT_ROLE);

    familyRepository = createMockRepository<Family>();
    familyRepository.findOne.mockImplementation(() =>
      Promise.resolve({ ...loggedFamilyRow } as Family),
    );

    membership = {
      addMember: jest.fn().mockResolvedValue(undefined),
      organizationExists: jest.fn().mockResolvedValue(true),
    };
    inviterSeenByMailer = null;
    requestPasswordReset = jest.fn(() => {
      inviterSeenByMailer = currentActivationInviter();
      return Promise.resolve({ status: true });
    });

    service = new UsersService(
      userRepository as unknown as Repository<User>,
      roleRepository as unknown as Repository<Role>,
      familyRepository as unknown as Repository<Family>,
      { get: jest.fn() } as unknown as ConfigService,
      { api: { requestPasswordReset } } as unknown as BetterAuthService,
      membership as unknown as OrganizationMembershipService,
      { deleteImage: jest.fn() } as unknown as MediaService,
      { notify: jest.fn() } as unknown as NotificationsService,
      {
        accountDisabled: jest.fn(),
        accountEnabled: jest.fn(),
        accountEmailChanged: jest.fn(),
      } as unknown as MailService,
    );
  });

  describe('createAccountByAdminWithStatus con isHouseholdHead', () => {
    it('exige familyId (400) y no crea nada', async () => {
      await expect(
        service.createAccountByAdminWithStatus(
          { ...ACCOUNT, roleIds: [ADMIN_ROLE.id], isHouseholdHead: true },
          ADMIN,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('deja a la cuenta como titular, reemplaza al anterior y lo informa para la auditoría', async () => {
      const result = await service.createAccountByAdminWithStatus(
        {
          ...ACCOUNT,
          roleIds: [RESIDENT_ROLE.id],
          familyId: FAMILY_ID,
          isHouseholdHead: true,
        },
        ADMIN,
      );

      expect(result.householdHead).toEqual({
        familyId: FAMILY_ID,
        previousHeadUserId: 'previous-head',
      });
      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "families" SET "headUserId" = $2'),
        [FAMILY_ID, 'new-user'],
      );
      // Alta de un administrador: el correo no nombra a ningún titular.
      expect(inviterSeenByMailer).toBeNull();
    });

    it('sin isHouseholdHead no toca la titularidad', async () => {
      const result = await service.createAccountByAdminWithStatus(
        { ...ACCOUNT, roleIds: [RESIDENT_ROLE.id], familyId: FAMILY_ID },
        ADMIN,
      );

      expect(result.householdHead).toBeNull();
      expect(managerQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('"headUserId" = $2'),
        expect.anything(),
      );
    });

    it('si no se puede fijar el titular, revierte la cuenta y responde 500', async () => {
      managerQuery.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.createAccountByAdminWithStatus(
          {
            ...ACCOUNT,
            roleIds: [RESIDENT_ROLE.id],
            familyId: FAMILY_ID,
            isHouseholdHead: true,
          },
          ADMIN,
        ),
      ).rejects.toBeInstanceOf(InternalServerErrorException);

      expect(userRepository.delete).toHaveBeenCalledWith('new-user');
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('la cuenta se crea sin teléfono (opcional de punta a punta)', async () => {
      await service.createAccountByAdminWithStatus(
        { ...ACCOUNT, roleIds: [RESIDENT_ROLE.id] },
        ADMIN,
      );

      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ email: ACCOUNT.email, phone: undefined }),
      );
    });
  });

  describe('createAccountByAdminWithStatus con una invitación aprobada (invitedBy)', () => {
    const invitedBy = {
      userId: HEAD.id,
      name: HEAD.name,
      condominiumName: 'Condominio San Lorenzo',
    };
    const dto = {
      ...ACCOUNT,
      roleIds: [RESIDENT_ROLE.id],
      familyId: FAMILY_ID,
    };

    it('crea la cuenta por el camino del administrador: rol Residente, familia, condominio del actor y invitedByUserId', async () => {
      const result = await service.createAccountByAdminWithStatus(
        dto,
        ADMIN,
        invitedBy,
      );

      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          roles: [RESIDENT_ROLE],
          family: expect.objectContaining({ id: FAMILY_ID }) as unknown,
          invitedByUserId: HEAD.id,
        }),
      );
      expect(membership.addMember).toHaveBeenCalledWith('new-user', ORG_A);
      expect(result.activationEmailSent).toBe(true);
      expect(result.householdHead).toBeNull();
      expect(inviterSeenByMailer).toEqual({
        name: HEAD.name,
        condominiumName: 'Condominio San Lorenzo',
      });
    });

    it('RoleAssignmentPolicy se aplica al administrador que aprueba: sin los permisos del rol Residente, 403 y no crea', async () => {
      const weakAdmin: TenantActor = {
        ...ADMIN,
        permissionNames: new Set(['users.create']),
      };

      await expect(
        service.createAccountByAdminWithStatus(dto, weakAdmin, invitedBy),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('un alta normal del administrador no guarda invitedByUserId ni nombra a un titular', async () => {
      await service.createAccountByAdminWithStatus(dto, ADMIN);

      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ invitedByUserId: null }),
      );
      expect(inviterSeenByMailer).toBeNull();
    });

    it('correo ya registrado: 409 con el campo (el administrador sí lo ve), sin crear', async () => {
      userRepository.findOne.mockResolvedValue({ id: 'otro' });

      const failure = await service
        .createAccountByAdminWithStatus(dto, ADMIN, invitedBy)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        field: 'email',
      });
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('si la membresía falla, revierte la cuenta (500) sin correo', async () => {
      membership.addMember.mockRejectedValue(new Error('boom'));

      await expect(
        service.createAccountByAdminWithStatus(dto, ADMIN, invitedBy),
      ).rejects.toBeInstanceOf(InternalServerErrorException);

      expect(userRepository.delete).toHaveBeenCalledWith('new-user');
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('si el correo no sale, la cuenta queda creada con activationEmailSent=false', async () => {
      requestPasswordReset.mockRejectedValue(new Error('smtp'));

      const result = await service.createAccountByAdminWithStatus(
        dto,
        ADMIN,
        invitedBy,
      );

      expect(result.activationEmailSent).toBe(false);
    });

    it('findResidentRole: el rol Residente sin permisos de plataforma; si falta o los trae, 500', async () => {
      await expect(service.findResidentRole()).resolves.toBe(RESIDENT_ROLE);
      expect(roleRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { name: 'Residente' } }),
      );

      roleRepository.findOne.mockResolvedValue(null);
      await expect(service.findResidentRole()).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );

      roleRepository.findOne.mockResolvedValue(
        makeRole('r', 'Residente', ['platform.manage-organizations']),
      );
      await expect(service.findResidentRole()).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
    });
  });

  describe('enlaces de activación', () => {
    it('un envío nuevo invalida los enlaces anteriores de la cuenta ANTES de pedir el nuevo', async () => {
      const order: string[] = [];
      managerQuery.mockImplementation((sql: string) => {
        if (sql.includes('DELETE FROM "verification"')) {
          order.push('invalidate');
        }
        return Promise.resolve([]);
      });
      requestPasswordReset.mockImplementation(() => {
        order.push('request');
        return Promise.resolve({ status: true });
      });

      await service.sendActivationEmail({ id: 'u1', email: 'u@x.cl' });

      expect(order).toEqual(['invalidate', 'request']);
      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining(`"identifier" LIKE 'reset-password:%'`),
        ['u1'],
      );
    });

    it('si el hook avisa que el correo NO salió (better-auth descarta el error del hook), sendActivationEmail devuelve false y no marca el envío', async () => {
      requestPasswordReset.mockImplementation(() => {
        markActivationEmailFailed();
        return Promise.resolve({ status: true });
      });
      managerQuery.mockResolvedValue([]);

      await expect(
        service.sendActivationEmail({ id: 'u1', email: 'u@x.cl' }),
      ).resolves.toBe(false);

      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('un fallo de un envío no contamina al siguiente', async () => {
      requestPasswordReset.mockImplementationOnce(() => {
        markActivationEmailFailed();
        return Promise.resolve({ status: true });
      });
      managerQuery.mockResolvedValue([]);

      await service.sendActivationEmail({ id: 'u1', email: 'u@x.cl' });
      await expect(
        service.sendActivationEmail({ id: 'u1', email: 'u@x.cl' }),
      ).resolves.toBe(true);
    });

    it('si no se pueden invalidar los anteriores, NO se envía el nuevo', async () => {
      managerQuery.mockRejectedValue(new Error('db down'));

      await expect(
        service.sendActivationEmail({ id: 'u1', email: 'u@x.cl' }),
      ).resolves.toBe(false);

      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('cambiar el correo (PATCH /users/:id) invalida los enlaces emitidos al anterior', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'u1',
        email: 'viejo@x.cl',
        roles: [],
        family: null,
      });

      await service.update('u1', { email: 'nuevo@x.cl' });

      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM "verification"'),
        ['u1'],
      );
    });

    it('un PATCH que no cambia el correo (o lo repite con otras mayúsculas) no toca los enlaces', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'u1',
        email: 'viejo@x.cl',
        roles: [],
        family: null,
      });

      await service.update('u1', { email: 'VIEJO@x.cl' });
      await service.update('u1', { name: 'Otro' });

      expect(managerQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM "verification"'),
        expect.anything(),
      );
    });
  });

  describe('resendHouseholdActivation', () => {
    const base = {
      familyId: FAMILY_ID,
      organizationId: ORG_A,
      userId: 'member-1',
      head: HEAD,
    };

    function pendingMember(overrides: Partial<User> = {}): User {
      return {
        id: 'member-1',
        email: 'm@x.cl',
        emailVerified: false,
        deletedAt: null,
        anonymizedAt: null,
        activationEmailSentAt: null,
        ...overrides,
      } as unknown as User;
    }

    /** UPDATE de reserva: `rows` = cupo concedido; `state` = lo que lee el SELECT de motivo. */
    function reservation(
      granted: boolean,
      state: Record<string, unknown> = {},
    ): void {
      managerQuery.mockImplementation((sql: string) => {
        if (sql.includes('FROM "organization"')) {
          return Promise.resolve([{ name: 'Condominio San Lorenzo' }]);
        }
        if (sql.includes('RETURNING "id"')) {
          return Promise.resolve(granted ? [{ id: 'member-1' }] : []);
        }
        if (sql.includes('AS "inWindow"')) {
          return Promise.resolve([state]);
        }
        return Promise.resolve([]);
      });
    }

    beforeEach(() => reservation(true));

    it('busca al usuario SOLO dentro de la familia del titular', async () => {
      userRepository.findOne.mockResolvedValue(pendingMember());

      await service.resendHouseholdActivation(base);

      expect(userRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'member-1', family: { id: FAMILY_ID } },
        }),
      );
      expect(inviterSeenByMailer).toEqual({
        name: HEAD.name,
        condominiumName: 'Condominio San Lorenzo',
      });
    });

    it('reserva el cupo con un UPDATE atómico con los topes (3 por 24 h, 5 en total, 60 s)', async () => {
      userRepository.findOne.mockResolvedValue(pendingMember());

      await service.resendHouseholdActivation(base);

      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining('RETURNING "id"'),
        [
          'member-1',
          '24 hours',
          HOUSEHOLD_RESEND_TOTAL_LIMIT,
          HOUSEHOLD_RESEND_WINDOW_LIMIT,
          60,
        ],
      );
      expect(HOUSEHOLD_RESEND_WINDOW_LIMIT).toBe(3);
      expect(HOUSEHOLD_RESEND_TOTAL_LIMIT).toBe(5);
    });

    it('un usuario que no es de esa familia responde 404 (como uno inexistente)', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await expect(
        service.resendHouseholdActivation(base),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('cuenta ya activa: 409; deshabilitada: 409 (sin gastar cupo)', async () => {
      userRepository.findOne.mockResolvedValue(
        pendingMember({ emailVerified: true }),
      );
      await expect(
        service.resendHouseholdActivation(base),
      ).rejects.toBeInstanceOf(ConflictException);

      userRepository.findOne.mockResolvedValue(
        pendingMember({ deletedAt: new Date() }),
      );
      await expect(
        service.resendHouseholdActivation(base),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(managerQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('RETURNING "id"'),
        expect.anything(),
      );
    });

    it.each([
      [
        'total de 5 alcanzado',
        { total: 5, inWindow: true, windowCount: 2 },
        /máximo de reenvíos/,
      ],
      [
        '3 en las últimas 24 h',
        { total: 3, inWindow: true, windowCount: 3 },
        /3 veces en las últimas 24 horas/,
      ],
      [
        'menos de 60 s desde el último envío',
        { total: 1, inWindow: true, windowCount: 1 },
        /Espera un minuto/,
      ],
    ])('429 por %s', async (_label, state, message) => {
      userRepository.findOne.mockResolvedValue(pendingMember());
      reservation(false, state);

      const failure = await service
        .resendHouseholdActivation(base)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(HttpException);
      expect((failure as HttpException).getStatus()).toBe(429);
      expect((failure as HttpException).message).toMatch(message);
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('si el envío falla, devuelve el cupo reservado y responde 503', async () => {
      userRepository.findOne.mockResolvedValue(pendingMember());
      requestPasswordReset.mockRejectedValue(new Error('smtp'));

      const failure = await service
        .resendHouseholdActivation(base)
        .catch((error: unknown) => error);

      expect((failure as HttpException).getStatus()).toBe(503);
      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining('GREATEST("householdResendCount" - 1, 0)'),
        ['member-1'],
      );
    });
  });

  describe('onboarding, política de privacidad y términos de uso', () => {
    const T0 = new Date('2026-12-01T12:00:00.000Z');
    const T1 = new Date('2026-12-05T12:00:00.000Z');
    const POLICY = CURRENT_PRIVACY_POLICY_VERSION;
    const TERMS = CURRENT_TERMS_VERSION;

    function state(overrides: Partial<User> = {}): void {
      userRepository.findOne.mockResolvedValue({
        id: 'u1',
        onboardingCompletedAt: null,
        privacyPolicyAcceptedVersion: null,
        privacyPolicyAcceptedAt: null,
        termsAcceptedVersion: null,
        termsAcceptedAt: null,
        ...overrides,
      });
    }

    const accepted: Partial<User> = {
      privacyPolicyAcceptedVersion: POLICY,
      privacyPolicyAcceptedAt: T0,
      termsAcceptedVersion: TERMS,
      termsAcceptedAt: T0,
    };

    it('accept-privacy guarda las dos versiones y sus fechas', async () => {
      state();

      const result = await service.acceptPrivacyPolicy('u1', POLICY, TERMS);

      expect(result.version).toBe(POLICY);
      expect(result.termsVersion).toBe(TERMS);
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        {
          privacyPolicyAcceptedVersion: POLICY,
          privacyPolicyAcceptedAt: result.acceptedAt,
          termsAcceptedVersion: TERMS,
          termsAcceptedAt: result.termsAcceptedAt,
        },
      );
    });

    it('accept-privacy es idempotente por par: ambas ya aceptadas conservan sus fechas y no escribe', async () => {
      state(accepted);

      const result = await service.acceptPrivacyPolicy('u1', POLICY, TERMS);

      expect(result).toEqual({
        version: POLICY,
        acceptedAt: T0,
        termsVersion: TERMS,
        termsAcceptedAt: T0,
      });
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('accept-privacy con la política ya aceptada y los términos pendientes: solo actualiza los términos', async () => {
      state({
        privacyPolicyAcceptedVersion: POLICY,
        privacyPolicyAcceptedAt: T0,
      });

      const result = await service.acceptPrivacyPolicy('u1', POLICY, TERMS);

      expect(result.acceptedAt).toBe(T0);
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        {
          termsAcceptedVersion: TERMS,
          termsAcceptedAt: result.termsAcceptedAt,
        },
      );
    });

    it('accept-privacy con los términos ya aceptados y la política anterior: solo actualiza la política', async () => {
      state({
        privacyPolicyAcceptedVersion: '5.0',
        privacyPolicyAcceptedAt: T0,
        termsAcceptedVersion: TERMS,
        termsAcceptedAt: T1,
      });

      const result = await service.acceptPrivacyPolicy('u1', POLICY, TERMS);

      expect(result.termsAcceptedAt).toBe(T1);
      expect(userRepository.update).toHaveBeenCalledTimes(1);
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        {
          privacyPolicyAcceptedVersion: POLICY,
          privacyPolicyAcceptedAt: result.acceptedAt,
        },
      );
    });

    it.each(['1.0', '2.5', '99.9', '3.1'])(
      'accept-privacy con una política que no es la vigente (%s): 400 y no guarda',
      async (version) => {
        state();

        await expect(
          service.acceptPrivacyPolicy('u1', version, TERMS),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(userRepository.update).not.toHaveBeenCalled();
      },
    );

    it.each(['0.9', '2.0', '99.9'])(
      'accept-privacy con términos que no son los vigentes (%s): 400 y no guarda',
      async (termsVersion) => {
        state();

        await expect(
          service.acceptPrivacyPolicy('u1', POLICY, termsVersion),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(userRepository.update).not.toHaveBeenCalled();
      },
    );

    it('complete con una política aceptada que ya no es la vigente: 409 y no marca nada', async () => {
      state({ ...accepted, privacyPolicyAcceptedVersion: '1.0' });

      await expect(service.completeOnboarding('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('complete sin política aceptada: 409 y no marca nada', async () => {
      state();

      await expect(service.completeOnboarding('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('complete con la política vigente pero sin términos: 409 y no marca nada', async () => {
      state({
        privacyPolicyAcceptedVersion: POLICY,
        privacyPolicyAcceptedAt: T0,
      });

      await expect(service.completeOnboarding('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('complete con términos de una versión que ya no es la vigente: 409', async () => {
      state({ ...accepted, termsAcceptedVersion: '0.9' });

      await expect(service.completeOnboarding('u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('complete fija la fecha solo si estaba vacía', async () => {
      userRepository.findOne
        .mockResolvedValueOnce({
          id: 'u1',
          ...accepted,
          onboardingCompletedAt: null,
        })
        .mockResolvedValueOnce({
          id: 'u1',
          ...accepted,
          onboardingCompletedAt: T0,
        });

      const result = await service.completeOnboarding('u1');

      expect(result.onboardingCompletedAt).toBe(T0);
      expect(userRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'u1' }),
        expect.objectContaining({
          onboardingCompletedAt: expect.any(Date) as unknown,
        }),
      );
    });

    it('complete es idempotente: con la fecha ya fijada no escribe', async () => {
      state({ ...accepted, onboardingCompletedAt: T0 });

      const result = await service.completeOnboarding('u1');

      expect(result.onboardingCompletedAt).toBe(T0);
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('usuario inexistente: 404', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await expect(
        service.acceptPrivacyPolicy('nadie', POLICY, TERMS),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('la titularidad se limpia al salir, deshabilitar o anonimizar', () => {
    it('deshabilitar quita la titularidad (UPDATE sobre families)', async () => {
      userRepository.findOne.mockResolvedValue({ id: 'u1' });
      userRepository.softDelete.mockResolvedValue({ affected: 1 });
      const context = Promise.resolve({
        internalAdapter: { deleteUserSessions: jest.fn() },
      });
      Object.defineProperty(
        (service as unknown as { betterAuthService: object }).betterAuthService,
        'instance',
        { get: () => ({ $context: context }) },
      );

      await service.disable('u1', 'admin-a');

      // La baja y la limpieza del titular van en UNA transacción.
      expect(userRepository.manager.transaction).toHaveBeenCalledTimes(1);
      expect(userRepository.softDelete).toHaveBeenCalledWith('u1');
      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining('SET "headUserId" = NULL'),
        ['u1', null],
      );
    });

    it('cambiarle la familia (PATCH /users/:id) limpia la titularidad de la anterior, salvo la nueva', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'u1',
        roles: [],
        family: { id: 'vieja' },
      });
      familyRepository.findOne.mockResolvedValue({
        id: 'nueva',
      });

      await service.update('u1', { familyId: 'nueva' });

      // El cambio de familia y la limpieza del titular van en UNA transacción.
      expect(userRepository.manager.transaction).toHaveBeenCalledTimes(1);
      expect(managerQuery).toHaveBeenCalledWith(
        expect.stringContaining('SET "headUserId" = NULL'),
        ['u1', 'nueva'],
      );
    });

    it('anonimizar borra el avance del onboarding y la aceptación de la política, y quita la titularidad', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'u1',
        deletedAt: new Date(),
        anonymizedAt: null,
        profilePictureKey: null,
      });
      const txQuery = jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('FOR UPDATE')
            ? [
                {
                  deletedAt: new Date(),
                  email: 'a@x.cl',
                  profilePictureKey: null,
                },
              ]
            : [],
        ),
      );
      const txUpdate = jest.fn().mockResolvedValue({ affected: 1 });
      userRepository.manager.transaction.mockImplementation(
        (work: (manager: object) => Promise<unknown>) =>
          work({ query: txQuery, update: txUpdate }),
      );

      await expect(
        service.anonymizeDisabledUser('u1', { keepPictures: false }),
      ).resolves.toBe('anonymized');

      expect(txUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { id: 'u1' },
        expect.objectContaining({
          onboardingCompletedAt: null,
          privacyPolicyAcceptedVersion: null,
          privacyPolicyAcceptedAt: null,
          termsAcceptedVersion: null,
          termsAcceptedAt: null,
        }),
      );
      expect(txQuery).toHaveBeenCalledWith(
        expect.stringContaining('SET "headUserId" = NULL'),
        ['u1', null],
      );
      // Y depura los datos de terceros de sus solicitudes de invitación.
      expect(txQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "household_invitations"'),
        ['u1'],
      );
    });

    it('sin cambio de familia en el PATCH no toca la titularidad', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'u1',
        roles: [],
        family: { id: 'vieja' },
      });

      await service.update('u1', { name: 'Otro' });

      expect(managerQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('SET "headUserId" = NULL'),
        expect.anything(),
      );
    });
  });
});
