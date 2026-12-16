import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { QueryFailedError, type FindOperator, type Repository } from 'typeorm';
import { ValidationPipe } from '@nestjs/common';
import { UpdateUserDto } from './dto/update-user.dto';
import type {
  NotificationsService,
  NotifyInput,
} from '../notifications/notifications.service';
import { UsersService } from './users.service';
import { currentVerificationPurpose } from '../auth/verification-email-context';
import { OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE } from '../auth/email-change.constants';
import type { MailService } from '../mail/mail.service';
import { MediaService } from '../storage/media.service';
import {
  addSessionEndedListener,
  notifySessionDeleted,
  type SessionEndedEvent,
} from '../auth/session-ended-events';
import type { User } from './entities/user.entity';
import type { Role } from '../roles/entities/role.entity';
import type { Family } from '../families/entities/family.entity';
import type { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { CONDOMINIUM_VIEW_ALL_PERMISSION } from '../common/constants/default-permissions.constant';
import { DEFAULT_ROLES } from '../common/constants/default-roles.constant';
import {
  createMockRepository,
  type MockRepository,
} from '../test-utils/mock-repository';

/**
 * Fase 4 · P5.A: alta con membresía (D11), `RoleAssignmentPolicy` (D10) y
 * usuarios acotados por condominio (`*ForActor`, D12).
 */
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0b02';

const ADMIN_PERMISSIONS = [
  'users.create',
  'users.read',
  'users.update',
  'users.delete',
  'visits.read',
  'visits.create',
  CONDOMINIUM_VIEW_ALL_PERMISSION,
];

function makeRole(id: string, name: string, permissions: string[]): Role {
  return {
    id,
    name,
    permissions: permissions.map((permissionName) => ({
      name: permissionName,
    })),
  } as Role;
}

const RESIDENT_ROLE = makeRole('role-residente', 'Residente', ['visits.read']);
const SUPER_ADMIN_ROLE = makeRole('role-super', 'Super Administrador', [
  'platform.manage-organizations',
  'users.create',
]);
const PLATFORM_ROLE = makeRole('role-platform', 'Plataforma custom', [
  'platform.manage-hubs',
]);
const SUPERSET_ROLE = makeRole('role-superset', 'Superset', [
  'visits.read',
  'cameras.delete',
]);
const ALL_ROLES = [
  RESIDENT_ROLE,
  SUPER_ADMIN_ROLE,
  PLATFORM_ROLE,
  SUPERSET_ROLE,
];

function adminOf(
  organizationId: string | null,
  overrides: Partial<TenantActor> = {},
): TenantActor {
  return {
    userId: 'admin-a',
    organizationId,
    isSuperAdmin: false,
    permissionNames: new Set(ADMIN_PERMISSIONS),
    ...overrides,
  };
}

const ADMIN_A = adminOf(ORG_A);
const SUPER_ADMIN: TenantActor = {
  userId: 'root',
  organizationId: null,
  isSuperAdmin: true,
  permissionNames: new Set(),
};

const NEW_ACCOUNT = {
  rut: '11222333-4',
  name: 'Pedro',
  email: 'pedro@correo.cl',
  phone: '+56911111111',
};

describe('UsersService — condominio y RoleAssignmentPolicy (Fase 4 · P5.A)', () => {
  let userRepository: MockRepository<User> & { restore: jest.Mock };
  let roleRepository: MockRepository<Role>;
  let familyRepository: MockRepository<Family>;
  let membership: {
    addMember: jest.Mock<Promise<void>, [string, string]>;
    organizationExists: jest.Mock<Promise<boolean>, [string]>;
    getOrganizationIdForUser: jest.Mock<Promise<string | null>, [string]>;
    isMemberOfOrganization: jest.Mock<Promise<boolean>, [string, string]>;
    isActiveMember: jest.Mock<Promise<boolean>, [string, string]>;
  };
  let requestPasswordReset: jest.Mock;
  let sendVerificationEmail: jest.Mock;
  /** Avisos por correo (MailService): nunca lanzan; se llaman DESPUÉS de confirmar la operación. */
  let mail: {
    accountDisabled: jest.Mock;
    accountEnabled: jest.Mock;
    emailChangedPrevious: jest.Mock;
    emailChangeConfirmation: jest.Mock;
  };
  /** Cierre de sesiones server-side de better-auth (corrección P5, cyber B2). */
  let deleteUserSessions: jest.Mock<Promise<void>, [string]>;
  let authContext: Promise<unknown>;
  let managerQuery: jest.Mock;
  let service: UsersService;
  let notify: jest.Mock<Promise<unknown[]>, [NotifyInput]>;
  /** Pertenencia simulada: userId -> condominio. */
  let memberships: Record<string, string>;

  function byIds(where: unknown): Role[] {
    const ids = (where as { id: FindOperator<string[]> }).id.value;
    return ALL_ROLES.filter((role) => ids.includes(role.id));
  }

  beforeEach(() => {
    notify = jest.fn<Promise<unknown[]>, [NotifyInput]>().mockResolvedValue([]);
    memberships = {};
    managerQuery = jest.fn().mockResolvedValue([]);
    userRepository = Object.assign(createMockRepository<User>(), {
      restore: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        query: managerQuery,
        // Baja y limpieza del titular van en una transacción (con su propio `query`).
        transaction: jest.fn(
          (
            work: (manager: {
              query: jest.Mock;
              getRepository: () => unknown;
            }) => Promise<unknown>,
          ) =>
            work({
              query: jest.fn().mockResolvedValue([]),
              getRepository: () => userRepository,
            }),
        ),
      },
    });
    userRepository.create.mockImplementation((data: Partial<User>) => ({
      ...data,
    }));
    userRepository.save.mockImplementation((user: Partial<User>) =>
      Promise.resolve({ id: user.id ?? 'new-user', ...user }),
    );
    userRepository.findOne.mockResolvedValue(null);
    userRepository.delete.mockResolvedValue({ affected: 1 });
    userRepository.softDelete.mockResolvedValue({ affected: 1 });

    roleRepository = createMockRepository<Role>();
    roleRepository.find.mockImplementation((options: { where: unknown }) =>
      Promise.resolve(byIds(options.where)),
    );
    roleRepository.findBy.mockImplementation((where: unknown) =>
      Promise.resolve(byIds(where)),
    );

    familyRepository = createMockRepository<Family>();
    familyRepository.findOne.mockResolvedValue(null);

    membership = {
      addMember: jest
        .fn<Promise<void>, [string, string]>()
        .mockResolvedValue(undefined),
      organizationExists: jest
        .fn<Promise<boolean>, [string]>()
        .mockResolvedValue(true),
      getOrganizationIdForUser: jest.fn((userId: string) =>
        Promise.resolve(memberships[userId] ?? null),
      ),
      isMemberOfOrganization: jest.fn((userId: string, orgId: string) =>
        Promise.resolve(memberships[userId] === orgId),
      ),
      isActiveMember: jest
        .fn<Promise<boolean>, [string, string]>()
        .mockResolvedValue(true),
    };
    requestPasswordReset = jest.fn().mockResolvedValue({ status: true });
    sendVerificationEmail = jest.fn().mockResolvedValue({ status: true });
    mail = {
      accountDisabled: jest.fn().mockResolvedValue(undefined),
      accountEnabled: jest.fn().mockResolvedValue(undefined),
      emailChangedPrevious: jest.fn().mockResolvedValue(undefined),
      emailChangeConfirmation: jest.fn().mockResolvedValue(undefined),
    };
    deleteUserSessions = jest
      .fn<Promise<void>, [string]>()
      .mockResolvedValue(undefined);
    authContext = Promise.resolve({ internalAdapter: { deleteUserSessions } });

    service = new UsersService(
      userRepository as unknown as Repository<User>,
      roleRepository as unknown as Repository<Role>,
      familyRepository as unknown as Repository<Family>,
      { get: jest.fn() } as unknown as ConfigService,
      {
        api: { requestPasswordReset, sendVerificationEmail },
        get instance() {
          return { $context: authContext };
        },
      } as unknown as BetterAuthService,
      membership as unknown as OrganizationMembershipService,
      {
        deleteImage: jest.fn().mockResolvedValue(true),
      } as unknown as MediaService,
      { notify } as unknown as NotificationsService,
      mail as unknown as MailService,
    );
  });

  /** Usuario existente con membresía en `organizationId`. */
  function existingUser(
    id: string,
    organizationId: string | null,
    roles: Role[] = [RESIDENT_ROLE],
  ): User {
    if (organizationId) {
      memberships[id] = organizationId;
    }
    const user = { id, name: id, email: `${id}@x.cl`, roles } as User;
    userRepository.findOne.mockImplementation(
      (options: { where: { id?: string } }) =>
        Promise.resolve(options.where.id === id ? user : null),
    );
    return user;
  }

  describe('createAccountByAdmin (membresía, D11)', () => {
    it('crea la cuenta en el condominio del actor y envía el email DESPUÉS de la membresía', async () => {
      const user = await service.createAccountByAdmin(
        { ...NEW_ACCOUNT, roleIds: [RESIDENT_ROLE.id] },
        ADMIN_A,
      );

      expect(user.roles).toEqual([RESIDENT_ROLE]);
      expect(membership.addMember).toHaveBeenCalledWith('new-user', ORG_A);
      expect(requestPasswordReset).toHaveBeenCalledTimes(1);
      expect(membership.addMember.mock.invocationCallOrder[0]).toBeLessThan(
        requestPasswordReset.mock.invocationCallOrder[0],
      );
    });

    it('si la membresía falla: borra la cuenta recién creada (compensación), 500 y sin email', async () => {
      membership.addMember.mockRejectedValue(new Error('member insert failed'));

      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, roleIds: [RESIDENT_ROLE.id] },
          ADMIN_A,
        ),
      ).rejects.toThrow(InternalServerErrorException);
      expect(userRepository.delete).toHaveBeenCalledWith('new-user');
      expect(requestPasswordReset).not.toHaveBeenCalled();
    });

    it('si además falla la compensación, igual responde 500 (no otro error)', async () => {
      membership.addMember.mockRejectedValue(new Error('member insert failed'));
      userRepository.delete.mockRejectedValue(new Error('delete failed'));

      await expect(
        service.createAccountByAdmin({ ...NEW_ACCOUNT }, ADMIN_A),
      ).rejects.toThrow(InternalServerErrorException);
    });

    it('un actor que no es super-admin y envía organizationId -> 403 sin crear nada', async () => {
      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, organizationId: ORG_A },
          ADMIN_A,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('actor sin condominio -> 403', async () => {
      await expect(
        service.createAccountByAdmin({ ...NEW_ACCOUNT }, adminOf(null)),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('super-admin con organizationId existente: la membresía va a ese condominio', async () => {
      await service.createAccountByAdmin(
        { ...NEW_ACCOUNT, roleIds: [RESIDENT_ROLE.id], organizationId: ORG_B },
        SUPER_ADMIN,
      );

      expect(membership.organizationExists).toHaveBeenCalledWith(ORG_B);
      expect(membership.addMember).toHaveBeenCalledWith('new-user', ORG_B);
    });

    it('super-admin con un organizationId que no existe -> 400', async () => {
      membership.organizationExists.mockResolvedValue(false);

      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, organizationId: ORG_B },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('super-admin sin organizationId -> 400, salvo una cuenta de plataforma (Super Administrador, sin membresía)', async () => {
      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, roleIds: [RESIDENT_ROLE.id] },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(BadRequestException);

      await service.createAccountByAdmin(
        { ...NEW_ACCOUNT, roleIds: [SUPER_ADMIN_ROLE.id] },
        SUPER_ADMIN,
      );
      expect(membership.addMember).not.toHaveBeenCalled();
      expect(requestPasswordReset).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['el rol "Super Administrador"', SUPER_ADMIN_ROLE],
      ['un rol con permisos platform.*', PLATFORM_ROLE],
      ['un rol con permisos que el actor no tiene', SUPERSET_ROLE],
    ])(
      'el admin no puede asignar %s -> 403 sin crear nada',
      async (_label, role) => {
        await expect(
          service.createAccountByAdmin(
            { ...NEW_ACCOUNT, roleIds: [role.id] },
            ADMIN_A,
          ),
        ).rejects.toThrow(ForbiddenException);
        expect(userRepository.save).not.toHaveBeenCalled();
        expect(membership.addMember).not.toHaveBeenCalled();
      },
    );

    it('un rol inexistente -> 400', async () => {
      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, roleIds: ['role-fantasma'] },
          ADMIN_A,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('familyId de una familia de OTRO condominio -> 403 sin crear nada', async () => {
      familyRepository.findOne.mockResolvedValue({
        id: 'family-b',
        organizationId: ORG_B,
      });

      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, familyId: 'family-b' },
          ADMIN_A,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('familyId de una familia del condominio: se asigna', async () => {
      const family = { id: 'family-a', organizationId: ORG_A } as Family;
      familyRepository.findOne.mockResolvedValue(family);

      const user = await service.createAccountByAdmin(
        { ...NEW_ACCOUNT, familyId: 'family-a' },
        ADMIN_A,
      );
      expect(user.family).toBe(family);
    });

    it('familyId inexistente -> 400', async () => {
      await expect(
        service.createAccountByAdmin(
          { ...NEW_ACCOUNT, familyId: 'family-x' },
          ADMIN_A,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findAllForActor (GET /users)', () => {
    it('super-admin: todos los usuarios (sin filtro)', async () => {
      userRepository.find.mockResolvedValue([]);

      await service.findAllForActor(SUPER_ADMIN);

      expect(userRepository.find).toHaveBeenCalledWith({
        relations: ['roles', 'family'],
        withDeleted: true,
      });
    });

    it('admin del condominio A: solo usuarios con membresía en A (subconsulta a member)', async () => {
      userRepository.find.mockResolvedValue([]);

      await service.findAllForActor(ADMIN_A);

      const [[options]] = userRepository.find.mock.calls as Array<
        [{ where: { id: FindOperator<string> } }]
      >;
      const idCondition = options.where.id;
      expect(idCondition.type).toBe('raw');
      expect(idCondition.objectLiteralParameters).toEqual({
        memberOrganizationId: ORG_A,
      });
      const sql = (idCondition.getSql as (alias: string) => string)('u.id');
      expect(sql).toContain('FROM member m');
      expect(sql).toContain(':memberOrganizationId');
    });

    it('sin condominium.view-all: solo él mismo', async () => {
      const self = existingUser('admin-a', ORG_A);

      const result = await service.findAllForActor(
        adminOf(ORG_A, { permissionNames: new Set(['users.read']) }),
      );

      expect(result).toEqual([self]);
      expect(userRepository.find).not.toHaveBeenCalled();
    });

    it('con view-all pero sin condominio: vacío, sin consultar', async () => {
      await expect(service.findAllForActor(adminOf(null))).resolves.toEqual([]);
      expect(userRepository.find).not.toHaveBeenCalled();
    });
  });

  describe('findOneForActor (GET /users/:id)', () => {
    it('admin de A no lee un usuario de B -> 404 (sin cargarlo)', async () => {
      existingUser('user-b', ORG_B);

      await expect(service.findOneForActor('user-b', ADMIN_A)).rejects.toThrow(
        NotFoundException,
      );
      expect(userRepository.findOne).not.toHaveBeenCalled();
    });

    it('admin de A lee un usuario de A', async () => {
      const user = existingUser('user-a', ORG_A);

      await expect(service.findOneForActor('user-a', ADMIN_A)).resolves.toBe(
        user,
      );
    });

    it('super-admin lee cualquiera sin consultar membresías', async () => {
      const user = existingUser('user-b', ORG_B);

      await expect(
        service.findOneForActor('user-b', SUPER_ADMIN),
      ).resolves.toBe(user);
      expect(membership.isMemberOfOrganization).not.toHaveBeenCalled();
    });

    it('sin condominium.view-all: solo a sí mismo', async () => {
      existingUser('user-a', ORG_A);
      const reader = adminOf(ORG_A, {
        permissionNames: new Set(['users.read']),
      });

      await expect(service.findOneForActor('user-a', reader)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('findOneInActorScope (lectura del valor anterior de la auditoría)', () => {
    it('admin de A no lee un usuario de B -> 404, sin cargarlo (no se lee otro condominio antes de autorizar)', async () => {
      existingUser('user-b', ORG_B);

      await expect(
        service.findOneInActorScope('user-b', ADMIN_A),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.findOneInActorScope('user-b', ADMIN_A, {
          includeDisabled: true,
        }),
      ).rejects.toThrow(NotFoundException);
      expect(userRepository.findOne).not.toHaveBeenCalled();
    });

    it('admin de A lee un usuario de A tal como está (sin proyección)', async () => {
      const user = existingUser('user-a', ORG_A);

      await expect(
        service.findOneInActorScope('user-a', ADMIN_A),
      ).resolves.toBe(user);
    });

    it('includeDisabled lee también la cuenta deshabilitada, acotada al condominio', async () => {
      const user = existingUser('user-a', ORG_A);
      userRepository.findOne.mockResolvedValue(user);

      await expect(
        service.findOneInActorScope('user-a', ADMIN_A, {
          includeDisabled: true,
        }),
      ).resolves.toBe(user);
      expect(userRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ withDeleted: true }),
      );
    });

    it('includeDisabled sobre una cuenta que no existe -> 404', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await expect(
        service.findOneInActorScope('user-a', SUPER_ADMIN, {
          includeDisabled: true,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('sin condominium.view-all: solo a sí mismo', async () => {
      existingUser('user-a', ORG_A);
      const reader = adminOf(ORG_A, {
        permissionNames: new Set(['users.read']),
      });

      await expect(
        service.findOneInActorScope('user-a', reader),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('findProfilePictureKeyForActor (GET /users/:id/profile-picture)', () => {
    const KEY = `users/${'a'.repeat(8)}-aaaa-aaaa-aaaa-${'a'.repeat(12)}/profile/x.jpg`;

    function withKey(
      id: string,
      organizationId: string | null,
      key: string | null,
    ) {
      const user = existingUser(id, organizationId);
      user.profilePictureKey = key;
      return user;
    }

    it('admin del mismo condominio obtiene la clave', async () => {
      withKey('user-a', ORG_A, KEY);
      await expect(
        service.findProfilePictureKeyForActor('user-a', ADMIN_A),
      ).resolves.toBe(KEY);
    });

    it('el propio usuario sin view-all obtiene su clave', async () => {
      withKey('user-a', ORG_A, KEY);
      const self = adminOf(ORG_A, {
        userId: 'user-a',
        permissionNames: new Set(),
      });
      await expect(
        service.findProfilePictureKeyForActor('user-a', self),
      ).resolves.toBe(KEY);
    });

    it('usuario de OTRO condominio -> 404 sin consultar la clave', async () => {
      withKey('user-b', ORG_B, KEY);
      await expect(
        service.findProfilePictureKeyForActor('user-b', ADMIN_A),
      ).rejects.toThrow(NotFoundException);
      expect(userRepository.findOne).not.toHaveBeenCalled();
    });

    it('sin view-all, la foto de otro -> 404', async () => {
      withKey('user-a', ORG_A, KEY);
      const reader = adminOf(ORG_A, {
        permissionNames: new Set(['users.read']),
      });
      await expect(
        service.findProfilePictureKeyForActor('user-a', reader),
      ).rejects.toThrow(NotFoundException);
    });

    it('con view-all pero SIN users.read, la foto de otro -> 404 (la propia sí)', async () => {
      withKey('user-a', ORG_A, KEY);
      const viewer = adminOf(ORG_A, {
        permissionNames: new Set(['condominium.view-all']),
      });
      await expect(
        service.findProfilePictureKeyForActor('user-a', viewer),
      ).rejects.toThrow(NotFoundException);
      expect(userRepository.findOne).not.toHaveBeenCalled();

      const self = adminOf(ORG_A, {
        userId: 'user-a',
        permissionNames: new Set(['condominium.view-all']),
      });
      await expect(
        service.findProfilePictureKeyForActor('user-a', self),
      ).resolves.toBe(KEY);
    });

    it('con view-all y users.read, la foto de otro sí', async () => {
      withKey('user-a', ORG_A, KEY);
      const viewer = adminOf(ORG_A, {
        permissionNames: new Set(['condominium.view-all', 'users.read']),
      });
      await expect(
        service.findProfilePictureKeyForActor('user-a', viewer),
      ).resolves.toBe(KEY);
    });

    it('sin foto en R2 (clave null) -> 404 con el mismo mensaje que un ajeno', async () => {
      withKey('user-a', ORG_A, null);
      const noPhoto = await service
        .findProfilePictureKeyForActor('user-a', ADMIN_A)
        .catch((e: NotFoundException) => e);
      withKey('user-b', ORG_B, KEY);
      const foreign = await service
        .findProfilePictureKeyForActor('user-b', ADMIN_A)
        .catch((e: NotFoundException) => e);
      expect(noPhoto).toBeInstanceOf(NotFoundException);
      expect((noPhoto as Error).message.replace('user-a', 'X')).toBe(
        (foreign as Error).message.replace('user-b', 'X'),
      );
    });

    it('super-admin ve cualquiera', async () => {
      withKey('user-b', ORG_B, KEY);
      await expect(
        service.findProfilePictureKeyForActor('user-b', SUPER_ADMIN),
      ).resolves.toBe(KEY);
    });
  });

  describe('User.toJSON (sin clave ni URL de la foto)', () => {
    it('serializa hasProfilePicture y nunca profilePictureKey/profilePicture/image', () => {
      const { User: UserEntity } = jest.requireActual<
        typeof import('./entities/user.entity')
      >('./entities/user.entity');
      const user = Object.assign(new UserEntity(), {
        id: 'u1',
        name: 'Ana',
        profilePictureKey: 'users/x/profile/y.jpg',
        profilePicture: 'https://res.cloudinary.com/x/y.jpg',
        image: 'https://img.example/z.jpg',
      });
      const json = JSON.parse(JSON.stringify(user)) as Record<string, unknown>;
      expect(json.hasProfilePicture).toBe(true);
      expect(json).not.toHaveProperty('profilePictureKey');
      expect(json).not.toHaveProperty('profilePicture');
      expect(json).not.toHaveProperty('image');
      expect(JSON.stringify(user)).not.toMatch(
        /cloudinary|profile\/y\.jpg|img\.example/,
      );
      (user as User).profilePictureKey = null;
      expect(
        (JSON.parse(JSON.stringify(user)) as Record<string, unknown>)
          .hasProfilePicture,
      ).toBe(false);
    });
  });

  describe('updateForActor (PATCH /users/:id)', () => {
    it('admin de A no edita un usuario de B -> 404 sin guardar', async () => {
      existingUser('user-b', ORG_B);

      await expect(
        service.updateForActor('user-b', { name: 'X' }, ADMIN_A),
      ).rejects.toThrow(NotFoundException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('no puede cambiar sus propios roles -> 403', async () => {
      existingUser('admin-a', ORG_A, [RESIDENT_ROLE]);

      await expect(
        service.updateForActor('admin-a', { roleIds: [] }, ADMIN_A),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('editar sus propios datos reenviando los MISMOS roles no pasa por la política', async () => {
      existingUser('admin-a', ORG_A, [RESIDENT_ROLE]);

      await service.updateForActor(
        'admin-a',
        { name: 'Nuevo nombre', roleIds: [RESIDENT_ROLE.id] },
        ADMIN_A,
      );
      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Nuevo nombre' }),
      );
    });

    it('asignar a un usuario de A un rol con más permisos que el actor -> 403', async () => {
      existingUser('user-a', ORG_A, []);

      await expect(
        service.updateForActor(
          'user-a',
          { roleIds: [SUPERSET_ROLE.id] },
          ADMIN_A,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('asignar a un usuario de A un rol dentro de sus permisos: OK', async () => {
      existingUser('user-a', ORG_A, []);

      await service.updateForActor(
        'user-a',
        { roleIds: [RESIDENT_ROLE.id] },
        ADMIN_A,
      );
      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ roles: [RESIDENT_ROLE] }),
      );
    });

    it('un super-admin con membresía en A no lo edita el admin de A -> 403', async () => {
      existingUser('root-member', ORG_A, [SUPER_ADMIN_ROLE]);

      await expect(
        service.updateForActor('root-member', { name: 'X' }, ADMIN_A),
      ).rejects.toThrow(ForbiddenException);
    });

    it('familyId de otro condominio -> 403 sin guardar', async () => {
      existingUser('user-a', ORG_A);
      familyRepository.findOne.mockResolvedValue({
        id: 'family-b',
        organizationId: ORG_B,
      });

      await expect(
        service.updateForActor('user-a', { familyId: 'family-b' }, ADMIN_A),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('el super-admin puede asignar "Super Administrador"', async () => {
      existingUser('user-b', ORG_B, []);

      await service.updateForActor(
        'user-b',
        { roleIds: [SUPER_ADMIN_ROLE.id] },
        SUPER_ADMIN,
      );
      expect(userRepository.save).toHaveBeenCalled();
    });

    describe('aviso de cambios de cuenta (account.changed)', () => {
      it('cambio de rol de OTRA persona: le avisa a ella, en su condominio y sin avisar al autor', async () => {
        existingUser('user-a', ORG_A, []);

        await service.updateForActor(
          'user-a',
          { roleIds: [RESIDENT_ROLE.id] },
          ADMIN_A,
        );

        expect(notify).toHaveBeenCalledTimes(1);
        const [input] = notify.mock.calls[0];
        expect(input.eventKey).toBe('account.changed');
        expect(input.recipients).toEqual({
          organizationId: ORG_A,
          userIds: ['user-a'],
          excludeUserIds: [ADMIN_A.userId],
        });
        expect(input.message).toContain(RESIDENT_ROLE.name);
      });

      it('cambio de familia de OTRA persona: avisa la familia nueva', async () => {
        existingUser('user-a', ORG_A);
        familyRepository.findOne.mockResolvedValue({
          id: 'family-a',
          name: 'Pérez',
          organizationId: ORG_A,
        });

        await service.updateForActor(
          'user-a',
          { familyId: 'family-a' },
          ADMIN_A,
        );

        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][0].message).toContain('Pérez');
      });

      it('si la persona se cambia algo a sí misma no se le avisa', async () => {
        existingUser('admin-a', ORG_A, [RESIDENT_ROLE]);

        await service.updateForActor(
          'admin-a',
          { name: 'Otro nombre', roleIds: [RESIDENT_ROLE.id] },
          ADMIN_A,
        );

        expect(notify).not.toHaveBeenCalled();
      });

      it('editar solo el nombre de otra persona no avisa nada', async () => {
        existingUser('user-a', ORG_A);

        await service.updateForActor('user-a', { name: 'Nuevo' }, ADMIN_A);

        expect(notify).not.toHaveBeenCalled();
      });

      it('un fallo del aviso no rompe la edición ya guardada', async () => {
        existingUser('user-a', ORG_A, []);
        notify.mockRejectedValue(new Error('cae el aviso'));

        await expect(
          service.updateForActor(
            'user-a',
            { roleIds: [RESIDENT_ROLE.id] },
            ADMIN_A,
          ),
        ).resolves.toBeDefined();
        expect(userRepository.save).toHaveBeenCalled();
      });

      it('habilitar la cuenta de otra persona le avisa; no se avisa al deshabilitar (no podría leerlo)', async () => {
        const disabled = existingUser('user-a', ORG_A);
        disabled.deletedAt = new Date();

        await service.enableForActor('user-a', ADMIN_A);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][0].recipients.userIds).toEqual(['user-a']);

        notify.mockClear();
        existingUser('user-a', ORG_A);
        await service.disableForActor('user-a', ADMIN_A);
        expect(notify).not.toHaveBeenCalled();
      });
    });
  });

  describe('removeForActor / disableForActor / enableForActor', () => {
    it('admin de A no borra un usuario de B -> 404', async () => {
      existingUser('user-b', ORG_B);

      await expect(service.removeForActor('user-b', ADMIN_A)).rejects.toThrow(
        NotFoundException,
      );
      expect(userRepository.delete).not.toHaveBeenCalled();
    });

    it('nadie se borra ni se deshabilita a sí mismo (tampoco el super-admin) -> 403', async () => {
      existingUser('admin-a', ORG_A);

      await expect(service.removeForActor('admin-a', ADMIN_A)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.disableForActor('admin-a', ADMIN_A)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.removeForActor('root', SUPER_ADMIN)).rejects.toThrow(
        ForbiddenException,
      );
      expect(userRepository.delete).not.toHaveBeenCalled();
      expect(userRepository.softDelete).not.toHaveBeenCalled();
    });

    it('el admin no borra ni deshabilita a un super-admin -> 403; el super-admin sí', async () => {
      existingUser('root-member', ORG_A, [SUPER_ADMIN_ROLE]);

      await expect(
        service.removeForActor('root-member', ADMIN_A),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.disableForActor('root-member', ADMIN_A),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.delete).not.toHaveBeenCalled();

      await service.removeForActor('root-member', SUPER_ADMIN);
      expect(userRepository.softDelete).toHaveBeenCalledWith('root-member');
      expect(userRepository.delete).not.toHaveBeenCalled();
    });

    it('admin de A borra y deshabilita usuarios de A', async () => {
      existingUser('user-a', ORG_A);

      await service.disableForActor('user-a', ADMIN_A);
      await service.removeForActor('user-a', ADMIN_A);

      expect(userRepository.softDelete).toHaveBeenCalledTimes(2);
      expect(userRepository.softDelete).toHaveBeenCalledWith('user-a');
      // DELETE ya no borra la fila: es la misma baja lógica que disable.
      expect(userRepository.delete).not.toHaveBeenCalled();
    });

    it('la baja guarda quién deshabilitó; habilitar lo limpia', async () => {
      existingUser('user-a', ORG_A);
      await service.removeForActor('user-a', ADMIN_A);
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'user-a' },
        { deletedById: ADMIN_A.userId },
      );

      const disabled = existingUser('user-b', ORG_A);
      disabled.deletedAt = new Date();
      await service.enableForActor('user-b', ADMIN_A);
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'user-b' },
        { deletedById: null },
      );
    });

    describe('avisos por correo (deshabilitar / habilitar)', () => {
      /** La cuenta alguna vez se activó (activatedAt, correo confirmado o contraseña). */
      const accountIsActivated = (activated: boolean): void => {
        managerQuery.mockImplementation((sql: string) =>
          Promise.resolve(sql.includes('"activated"') ? [{ activated }] : []),
        );
      };

      it('deshabilitar avisa a la dirección de la cuenta DESPUÉS de la baja, sin motivo', async () => {
        existingUser('user-a', ORG_A);
        accountIsActivated(true);

        await service.disableForActor('user-a', ADMIN_A);

        expect(mail.accountDisabled).toHaveBeenCalledTimes(1);
        expect(mail.accountDisabled).toHaveBeenCalledWith({
          email: 'user-a@x.cl',
          name: 'user-a',
        });
        expect(
          userRepository.softDelete.mock.invocationCallOrder[0],
        ).toBeLessThan(mail.accountDisabled.mock.invocationCallOrder[0]);
      });

      it('una cuenta que nunca se activó (invitación pendiente) NO recibe "tu cuenta fue deshabilitada"', async () => {
        existingUser('user-a', ORG_A);
        accountIsActivated(false);

        await service.disableForActor('user-a', ADMIN_A);

        expect(userRepository.softDelete).toHaveBeenCalledWith('user-a');
        expect(mail.accountDisabled).not.toHaveBeenCalled();
      });

      it('si no se puede saber si la cuenta se activó, la baja igual se completa y no se avisa', async () => {
        existingUser('user-a', ORG_A);
        managerQuery.mockImplementation((sql: string) =>
          sql.includes('"activated"')
            ? Promise.reject(new Error('db down'))
            : Promise.resolve([]),
        );

        await expect(
          service.disableForActor('user-a', ADMIN_A),
        ).resolves.toEqual(expect.objectContaining({ affected: 1 }));

        expect(mail.accountDisabled).not.toHaveBeenCalled();
      });

      it('si la baja falla (usuario fuera del alcance o transacción caída) no se envía nada', async () => {
        accountIsActivated(true);
        existingUser('user-b', ORG_B);
        await expect(
          service.disableForActor('user-b', ADMIN_A),
        ).rejects.toThrow(NotFoundException);

        existingUser('user-a', ORG_A);
        userRepository.softDelete.mockRejectedValueOnce(new Error('db down'));
        await expect(
          service.disableForActor('user-a', ADMIN_A),
        ).rejects.toThrow(InternalServerErrorException);

        expect(mail.accountDisabled).not.toHaveBeenCalled();
      });

      it('habilitar avisa a la dirección de la cuenta DESPUÉS de restaurarla', async () => {
        const disabled = existingUser('user-a', ORG_A);
        disabled.deletedAt = new Date();
        accountIsActivated(true);

        await service.enableForActor('user-a', ADMIN_A);
        await new Promise((resolve) => setImmediate(resolve));

        expect(mail.accountEnabled).toHaveBeenCalledWith({
          email: 'user-a@x.cl',
          name: 'user-a',
        });
        expect(userRepository.restore.mock.invocationCallOrder[0]).toBeLessThan(
          mail.accountEnabled.mock.invocationCallOrder[0],
        );
      });

      it('habilitar una cuenta que nunca se activó NO manda "habilitada de nuevo"', async () => {
        const disabled = existingUser('user-a', ORG_A);
        disabled.deletedAt = new Date();
        accountIsActivated(false);

        await service.enableForActor('user-a', ADMIN_A);
        await new Promise((resolve) => setImmediate(resolve));

        expect(userRepository.restore).toHaveBeenCalledWith('user-a');
        expect(mail.accountEnabled).not.toHaveBeenCalled();
      });

      it('si habilitar falla (ya estaba habilitada), no se envía nada', async () => {
        existingUser('user-a', ORG_A);
        accountIsActivated(true);

        await expect(
          service.enableForActor('user-a', ADMIN_A),
        ).rejects.toThrow();
        await new Promise((resolve) => setImmediate(resolve));

        expect(mail.accountEnabled).not.toHaveBeenCalled();
      });
    });

    it('enable: usuario de B -> 404; usuario de A deshabilitado -> se habilita', async () => {
      existingUser('user-b', ORG_B);
      await expect(service.enableForActor('user-b', ADMIN_A)).rejects.toThrow(
        NotFoundException,
      );

      const disabled = existingUser('user-a', ORG_A);
      disabled.deletedAt = new Date();
      await service.enableForActor('user-a', ADMIN_A);
      expect(userRepository.restore).toHaveBeenCalledWith('user-a');
    });
  });

  /**
   * Corrección P6 (cyber+QA): deshabilitar cierra las sesiones (el hook de
   * borrado corta el socket al instante) y habilitar no revive ninguna
   * sesión anterior.
   */
  describe('disable / enable cierran las sesiones (corrección P6)', () => {
    /** `session` simulada: userId -> ids de sesión vivas. */
    let sessionStore: Map<string, string[]>;
    let ended: SessionEndedEvent[];
    let removeListener: () => void;

    /** Sesión nueva del usuario (un login, aunque esté deshabilitado). */
    function login(userId: string): string {
      const sessionId = `sess-${userId}-${(sessionStore.get(userId) ?? []).length + 1}-${Math.random()}`;
      sessionStore.set(userId, [
        ...(sessionStore.get(userId) ?? []),
        sessionId,
      ]);
      return sessionId;
    }

    function isAlive(userId: string, sessionId: string): boolean {
      return (sessionStore.get(userId) ?? []).includes(sessionId);
    }

    beforeEach(() => {
      sessionStore = new Map();
      ended = [];
      removeListener = addSessionEndedListener((event) => ended.push(event));
      // Como better-auth: borra las filas y corre `session.delete.after` por
      // cada una (sin contexto de endpoint: motivo `revoked`).
      deleteUserSessions.mockImplementation((userId: string) => {
        for (const id of sessionStore.get(userId) ?? []) {
          notifySessionDeleted(
            { id, userId, expiresAt: new Date(Date.now() + 3_600_000) },
            null,
          );
        }
        sessionStore.delete(userId);
        return Promise.resolve();
      });
    });

    afterEach(() => {
      removeListener();
    });

    it('deshabilitar: soft-delete y DESPUÉS cierra todas sus sesiones; el gateway recibe revoked por cada una', async () => {
      existingUser('user-a', ORG_A);
      const laptop = login('user-a');
      const phone = login('user-a');

      await expect(service.disableForActor('user-a', ADMIN_A)).resolves.toEqual(
        expect.objectContaining({ affected: 1 }),
      );

      expect(userRepository.softDelete).toHaveBeenCalledWith('user-a');
      expect(deleteUserSessions).toHaveBeenCalledWith('user-a');
      expect(
        userRepository.softDelete.mock.invocationCallOrder[0],
      ).toBeLessThan(deleteUserSessions.mock.invocationCallOrder[0]);
      expect(isAlive('user-a', laptop)).toBe(false);
      expect(isAlive('user-a', phone)).toBe(false);
      expect(ended.map((event) => event.sessionId).sort()).toEqual(
        [laptop, phone].sort(),
      );
      expect(new Set(ended.map((event) => event.reason))).toEqual(
        new Set(['revoked']),
      );
    });

    it('deshabilitar borra los enlaces de restablecimiento/activación pendientes de la cuenta', async () => {
      existingUser('user-a', ORG_A);

      await service.disableForActor('user-a', ADMIN_A);

      const call = managerQuery.mock.calls.find(([sql]: [string]) =>
        sql.includes('DELETE FROM "verification"'),
      ) as [string, string[]];
      expect(call[0]).toContain(`"identifier" LIKE 'reset-password:%'`);
      expect(call[1]).toEqual(['user-a']);
      // Después del soft-delete.
      const deleteIndex = managerQuery.mock.calls.findIndex(([sql]: [string]) =>
        sql.includes('DELETE FROM "verification"'),
      );
      expect(
        userRepository.softDelete.mock.invocationCallOrder[0],
      ).toBeLessThan(managerQuery.mock.invocationCallOrder[deleteIndex]);
    });

    it('los enlaces se borran aunque no se puedan cerrar las sesiones; y un fallo del borrado no tumba la baja', async () => {
      existingUser('user-a', ORG_A);
      deleteUserSessions.mockRejectedValue(new Error('adapter down'));
      managerQuery.mockImplementation((sql: string) =>
        sql.includes('"verification"')
          ? Promise.reject(new Error('db down'))
          : Promise.resolve([]),
      );

      await expect(service.disableForActor('user-a', ADMIN_A)).resolves.toEqual(
        expect.objectContaining({ affected: 1 }),
      );

      deleteUserSessions.mockRejectedValue(new Error('adapter down'));
      managerQuery.mockReset();
      managerQuery.mockImplementation((sql: string) =>
        sql.includes('"session"')
          ? Promise.reject(new Error('db down'))
          : Promise.resolve([]),
      );
      await expect(service.disableForActor('user-a', ADMIN_A)).rejects.toThrow(
        InternalServerErrorException,
      );
      expect(
        managerQuery.mock.calls.some(([sql]: [string]) =>
          sql.includes('DELETE FROM "verification"'),
        ),
      ).toBe(true);
    });

    it('sin better-auth disponible: cierra las sesiones con SQL (sin hook; cae en la revalidación del socket)', async () => {
      existingUser('user-a', ORG_A);
      deleteUserSessions.mockRejectedValue(new Error('adapter down'));

      await service.disableForActor('user-a', ADMIN_A);

      expect(managerQuery).toHaveBeenCalledWith(
        'DELETE FROM "session" WHERE "userId" = $1',
        ['user-a'],
      );
    });

    it('si no se pueden cerrar las sesiones: 500 explícito (la cuenta ya quedó deshabilitada)', async () => {
      existingUser('user-a', ORG_A);
      deleteUserSessions.mockRejectedValue(new Error('adapter down'));
      managerQuery.mockRejectedValue(new Error('db down'));

      await expect(service.disableForActor('user-a', ADMIN_A)).rejects.toThrow(
        new InternalServerErrorException(
          'El usuario quedó deshabilitado, pero no se pudieron cerrar sus sesiones abiertas. No puede usarlas mientras esté deshabilitado y se cerrarán al volver a habilitarlo.',
        ),
      );
      expect(userRepository.softDelete).toHaveBeenCalledWith('user-a');
    });

    it('re-habilitar NO reactiva la sesión vieja (ni una abierta mientras estaba deshabilitado)', async () => {
      const user = existingUser('user-a', ORG_A);
      const before = login('user-a');
      // El cierre al deshabilitar falla por completo: la sesión queda en la BD.
      deleteUserSessions.mockRejectedValueOnce(new Error('adapter down'));
      // Falla solo el borrado de la tabla `session` (no cuenta cuántas consultas
      // hace la purga biométrica antes).
      managerQuery.mockImplementation((sql: string) =>
        sql.includes('"session"')
          ? Promise.reject(new Error('db down'))
          : Promise.resolve([]),
      );
      await expect(service.disableForActor('user-a', ADMIN_A)).rejects.toThrow(
        InternalServerErrorException,
      );
      managerQuery.mockReset().mockResolvedValue([]);
      expect(isAlive('user-a', before)).toBe(true);
      // better-auth no conoce el soft-delete: un login sigue creando sesión.
      const whileDisabled = login('user-a');
      user.deletedAt = new Date();

      await service.enableForActor('user-a', ADMIN_A);

      expect(isAlive('user-a', before)).toBe(false);
      expect(isAlive('user-a', whileDisabled)).toBe(false);
      expect(deleteUserSessions.mock.invocationCallOrder.at(-1)).toBeLessThan(
        userRepository.restore.mock.invocationCallOrder[0],
      );
      expect(userRepository.restore).toHaveBeenCalledWith('user-a');
    });

    it('habilitar: si no se pueden cerrar las sesiones anteriores, NO restaura (sigue deshabilitado) y responde 500', async () => {
      const user = existingUser('user-a', ORG_A);
      user.deletedAt = new Date();
      deleteUserSessions.mockRejectedValue(new Error('adapter down'));
      managerQuery.mockRejectedValue(new Error('db down'));

      await expect(service.enableForActor('user-a', ADMIN_A)).rejects.toThrow(
        new InternalServerErrorException(
          'No se pudieron cerrar las sesiones anteriores del usuario; sigue deshabilitado. Vuelve a intentarlo.',
        ),
      );
      expect(userRepository.restore).not.toHaveBeenCalled();
    });

    it('DELETE /users/:id: da de baja (soft delete) y cierra las sesiones (revoked al gateway)', async () => {
      existingUser('user-a', ORG_A);
      const session = login('user-a');

      await service.removeForActor('user-a', ADMIN_A);

      expect(isAlive('user-a', session)).toBe(false);
      expect(ended).toEqual([
        { sessionId: session, userId: 'user-a', reason: 'revoked' },
      ]);
      expect(
        userRepository.softDelete.mock.invocationCallOrder[0],
      ).toBeLessThan(deleteUserSessions.mock.invocationCallOrder[0]);
      expect(userRepository.delete).not.toHaveBeenCalled();
    });

    it('DELETE de alguien fuera del alcance no toca sus sesiones', async () => {
      existingUser('user-b', ORG_B);
      login('user-b');

      await expect(service.removeForActor('user-b', ADMIN_A)).rejects.toThrow(
        NotFoundException,
      );
      expect(deleteUserSessions).not.toHaveBeenCalled();
    });

    it('deshabilitar a alguien fuera del alcance (403/404) no toca sus sesiones', async () => {
      existingUser('user-b', ORG_B);
      login('user-b');

      await expect(service.disableForActor('user-b', ADMIN_A)).rejects.toThrow(
        NotFoundException,
      );
      expect(deleteUserSessions).not.toHaveBeenCalled();
      expect(sessionStore.get('user-b')).toHaveLength(1);
    });
  });

  describe('proyección de GET /users y GET /users/:id (P5.C)', () => {
    /** Conserje: `users.read` + `condominium.view-all`, sin `users.update`. */
    const CONCIERGE_A = adminOf(ORG_A, {
      userId: 'conserje-a',
      permissionNames: new Set(['users.read', CONDOMINIUM_VIEW_ALL_PERMISSION]),
    });

    function fullUser(id: string): User {
      return {
        id,
        name: `Nombre ${id}`,
        email: `${id}@x.cl`,
        rut: '11111111-1',
        phone: '+56900000000',
        roles: [RESIDENT_ROLE],
        family: { id: 'fam-1', name: 'Familia Uno' },
      } as unknown as User;
    }

    it('sin users.update: cada usuario (que no es el propio) va como { id, name, family: { id, name } | null }', async () => {
      userRepository.find.mockResolvedValue([
        fullUser('res-1'),
        { ...fullUser('res-2'), family: null },
      ]);

      const result = await service.findAllForActor(CONCIERGE_A);

      expect(result).toEqual([
        {
          id: 'res-1',
          name: 'Nombre res-1',
          family: { id: 'fam-1', name: 'Familia Uno' },
        },
        { id: 'res-2', name: 'Nombre res-2', family: null },
      ]);
      // Sin email, RUT, teléfono ni roles.
      for (const entry of result) {
        expect(Object.keys(entry).sort()).toEqual(['family', 'id', 'name']);
      }
    });

    it('con users.update (Administrador): el detalle completo', async () => {
      const user = fullUser('res-1');
      userRepository.find.mockResolvedValue([user]);

      await expect(service.findAllForActor(ADMIN_A)).resolves.toEqual([user]);
    });

    it('super-admin: el detalle completo', async () => {
      const user = fullUser('res-1');
      userRepository.find.mockResolvedValue([user]);

      await expect(service.findAllForActor(SUPER_ADMIN)).resolves.toEqual([
        user,
      ]);
    });

    it('el propio usuario va siempre completo (sin view-all solo se ve a sí mismo)', async () => {
      const self = existingUser('conserje-a', ORG_A);
      userRepository.find.mockResolvedValue([self, fullUser('res-1')]);

      const result = await service.findAllForActor(CONCIERGE_A);

      expect(result[0]).toBe(self);
      expect(result[1]).toEqual({
        id: 'res-1',
        name: 'Nombre res-1',
        family: { id: 'fam-1', name: 'Familia Uno' },
      });
    });

    it('GET /users/:id sin users.update: proyección; con users.update: detalle', async () => {
      const user = existingUser('user-a', ORG_A);
      user.family = { id: 'fam-1', name: 'Familia Uno' } as Family;

      await expect(
        service.findOneForActor('user-a', CONCIERGE_A),
      ).resolves.toEqual({
        id: 'user-a',
        name: 'user-a',
        family: { id: 'fam-1', name: 'Familia Uno' },
      });
      await expect(service.findOneForActor('user-a', ADMIN_A)).resolves.toBe(
        user,
      );
    });
  });

  it('DELETE de un usuario con registros asociados ya no es un 409: nunca borra la fila (la baja es lógica)', async () => {
    existingUser('user-a', ORG_A);

    await expect(service.removeForActor('user-a', ADMIN_A)).resolves.toEqual(
      expect.objectContaining({ affected: 1 }),
    );
    expect(userRepository.delete).not.toHaveBeenCalled();
  });

  describe('corrección P5 (cyber B2): cambio de email de OTRO usuario', () => {
    function userWithEmail(id: string, email: string): User {
      const user = existingUser(id, ORG_A);
      user.email = email;
      user.emailVerified = true;
      return user;
    }

    it('residual de B2: un actor que no es super-admin (aunque sea Administrador) -> 403 sin guardar', async () => {
      userWithEmail('user-a', 'antes@x.cl');

      await expect(
        service.updateForActor('user-a', { email: 'despues@x.cl' }, ADMIN_A),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.save).not.toHaveBeenCalled();
      expect(deleteUserSessions).not.toHaveBeenCalled();
    });

    it('el super-admin: deja el email sin verificar y cierra todas sus sesiones (API server-side de better-auth)', async () => {
      userWithEmail('user-a', 'antes@x.cl');

      await service.updateForActor(
        'user-a',
        { email: 'despues@x.cl' },
        SUPER_ADMIN,
      );

      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'despues@x.cl',
          emailVerified: false,
        }),
      );
      expect(deleteUserSessions).toHaveBeenCalledWith('user-a');
      // Las sesiones salieron por better-auth: ningún DELETE de session por SQL.
      expect(managerQuery).not.toHaveBeenCalledWith(
        'DELETE FROM "session" WHERE "userId" = $1',
        expect.anything(),
      );
    });

    it('si better-auth no está disponible, borra las filas de session', async () => {
      userWithEmail('user-a', 'antes@x.cl');
      authContext = Promise.reject(new Error('sin contexto'));
      authContext.catch(() => undefined);

      await service.updateForActor(
        'user-a',
        { email: 'despues@x.cl' },
        SUPER_ADMIN,
      );

      expect(managerQuery).toHaveBeenCalledWith(
        'DELETE FROM "session" WHERE "userId" = $1',
        ['user-a'],
      );
    });

    it('si no se pueden cerrar las sesiones por ninguna vía -> 500', async () => {
      userWithEmail('user-a', 'antes@x.cl');
      deleteUserSessions.mockRejectedValue(new Error('adapter down'));
      managerQuery.mockRejectedValue(new Error('db down'));

      await expect(
        service.updateForActor(
          'user-a',
          { email: 'despues@x.cl' },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(InternalServerErrorException);
    });

    it('el mismo email (otra capitalización), otro campo o el mismo email propio: no cierra sesiones', async () => {
      userWithEmail('user-a', 'antes@x.cl');
      await service.updateForActor('user-a', { email: 'ANTES@x.cl' }, ADMIN_A);
      await service.updateForActor('user-a', { name: 'Otro nombre' }, ADMIN_A);
      userWithEmail('admin-a', 'admin@x.cl');
      await service.updateForActor('admin-a', { email: 'ADMIN@x.cl' }, ADMIN_A);

      expect(deleteUserSessions).not.toHaveBeenCalled();
      for (const [saved] of userRepository.save.mock.calls as Array<[User]>) {
        expect(saved.emailVerified).toBe(true);
      }
    });

    describe('avisos por correo del cambio de correo', () => {
      const flush = (): Promise<void> =>
        new Promise((resolve) => setImmediate(resolve));
      const accountIsActivated = (activated: boolean): void => {
        managerQuery.mockImplementation((sql: string) =>
          Promise.resolve(sql.includes('"activated"') ? [{ activated }] : []),
        );
      };

      it('el super-admin cambia el correo de una cuenta en uso: aviso al anterior (confirmado) y confirmación a la nueva con el texto de la administración', async () => {
        userWithEmail('user-a', 'antes@x.cl');
        accountIsActivated(true);
        let purpose: string | undefined;
        sendVerificationEmail.mockImplementation(() => {
          purpose = currentVerificationPurpose();
          return Promise.resolve({ status: true });
        });

        await service.updateForActor(
          'user-a',
          { email: 'despues@x.cl' },
          SUPER_ADMIN,
        );
        await flush();

        expect(mail.emailChangedPrevious).toHaveBeenCalledWith({
          userId: 'user-a',
          previousEmail: 'antes@x.cl',
          newEmail: 'despues@x.cl',
          name: 'user-a',
          previousWasConfirmed: true,
        });
        expect(sendVerificationEmail).toHaveBeenCalledWith({
          body: {
            email: 'despues@x.cl',
            callbackURL: 'http://localhost:5173/auth/confirm-account',
          },
        });
        expect(purpose).toBe('administration');
        expect(requestPasswordReset).not.toHaveBeenCalled();
        expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
        expect(userRepository.save.mock.invocationCallOrder[0]).toBeLessThan(
          mail.emailChangedPrevious.mock.invocationCallOrder[0],
        );
      });

      it('cuenta PENDIENTE de activar: el cambio borró su enlace, así que se reenvía la ACTIVACIÓN a la dirección nueva (no la confirmación)', async () => {
        const user = userWithEmail('user-a', 'antes@x.cl');
        user.emailVerified = false;
        accountIsActivated(false);

        await service.updateForActor(
          'user-a',
          { email: 'despues@x.cl' },
          SUPER_ADMIN,
        );
        await flush();

        expect(requestPasswordReset).toHaveBeenCalledWith({
          body: expect.objectContaining({ email: 'despues@x.cl' }) as unknown,
        });
        expect(sendVerificationEmail).not.toHaveBeenCalled();
        // La dirección anterior nunca se confirmó ni la cuenta se activó.
        expect(mail.emailChangedPrevious).toHaveBeenCalledWith(
          expect.objectContaining({ previousWasConfirmed: false }),
        );
      });

      it('un fallo al pedir el enlace de confirmación no hace fallar el cambio', async () => {
        userWithEmail('user-a', 'antes@x.cl');
        accountIsActivated(true);
        sendVerificationEmail.mockRejectedValue(new Error('smtp caído'));

        await expect(
          service.updateForActor(
            'user-a',
            { email: 'despues@x.cl' },
            SUPER_ADMIN,
          ),
        ).resolves.toBeDefined();
        await flush();

        expect(mail.emailChangedPrevious).toHaveBeenCalledTimes(1);
      });

      it('la propia persona NO cambia su correo por PATCH /users/:id: 400 que apunta a Mi perfil, sin guardar, sin correos ni sesiones cerradas', async () => {
        const user = userWithEmail('admin-a', 'admin@x.cl');
        accountIsActivated(true);

        for (const actor of [ADMIN_A, { ...SUPER_ADMIN, userId: 'admin-a' }]) {
          const attempt = service.updateForActor(
            'admin-a',
            { email: 'nuevo-admin@x.cl' },
            actor,
          );
          await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
          await expect(attempt).rejects.toThrow(
            OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE,
          );
        }
        await flush();

        expect(userRepository.save).not.toHaveBeenCalled();
        expect(user.email).toBe('admin@x.cl');
        expect(mail.emailChangedPrevious).not.toHaveBeenCalled();
        expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
        expect(sendVerificationEmail).not.toHaveBeenCalled();
        expect(deleteUserSessions).not.toHaveBeenCalled();
      });

      it('cambiar el correo de OTRA cuenta borra su cambio de correo propio pendiente', async () => {
        userWithEmail('user-a', 'antes@x.cl');
        accountIsActivated(true);

        await service.updateForActor(
          'user-a',
          { email: 'despues@x.cl' },
          SUPER_ADMIN,
        );

        expect(managerQuery).toHaveBeenCalledWith(
          'DELETE FROM "pending_email_changes" WHERE "userId" = $1',
          ['user-a'],
        );
      });

      it('mismo correo (otra capitalización), otro campo o un 403: no se envía nada', async () => {
        userWithEmail('user-a', 'antes@x.cl');
        await service.updateForActor(
          'user-a',
          { email: 'ANTES@x.cl' },
          ADMIN_A,
        );
        await service.updateForActor('user-a', { name: 'Otro' }, ADMIN_A);
        await expect(
          service.updateForActor('user-a', { email: 'otro@x.cl' }, ADMIN_A),
        ).rejects.toThrow(ForbiddenException);
        await flush();

        expect(mail.emailChangedPrevious).not.toHaveBeenCalled();
        expect(mail.emailChangeConfirmation).not.toHaveBeenCalled();
        expect(sendVerificationEmail).not.toHaveBeenCalled();
      });
    });

    it('UpdateUserDto ya no acepta emailVerified (400 con forbidNonWhitelisted)', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        pipe.transform(
          { emailVerified: true },
          { type: 'body', metatype: UpdateUserDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('corrección P5 (QA): duplicados -> 409 con el campo', () => {
    function duplicate(detail: string, constraint?: string): QueryFailedError {
      return new QueryFailedError(
        'INSERT INTO "user"',
        [],
        Object.assign(new Error('duplicate key'), {
          code: '23505',
          detail,
          constraint,
        }),
      );
    }

    async function conflictBodyOf(promise: Promise<unknown>): Promise<unknown> {
      const error = await promise.then(
        () => null,
        (rejection: unknown) => rejection,
      );
      expect(error).toBeInstanceOf(ConflictException);
      return (error as ConflictException).getResponse();
    }

    it.each([
      [
        'phone',
        'Key (phone)=(+56911111111) already exists.',
        'El teléfono ya está en uso',
      ],
      [
        'rut',
        'Key (rut)=(11222333-4) already exists.',
        'El RUT ya está en uso',
      ],
      [
        'email',
        'Key (email)=(pedro@correo.cl) already exists.',
        'El email ya está en uso',
      ],
    ])(
      'alta con %s repetido -> 409 { message, field }',
      async (field, detail, message) => {
        userRepository.save.mockRejectedValueOnce(duplicate(detail));

        await expect(
          conflictBodyOf(
            service.createAccountByAdmin(
              { ...NEW_ACCOUNT, roleIds: [] },
              ADMIN_A,
            ),
          ),
        ).resolves.toEqual({
          statusCode: 409,
          error: 'Conflict',
          message,
          field,
        });
      },
    );

    it('sin detalle: el campo sale del nombre del constraint', async () => {
      userRepository.save.mockRejectedValueOnce(
        duplicate('', 'UQ_8e1f623798118e629b46a9e6299'),
      );

      await expect(
        conflictBodyOf(
          service.createAccountByAdmin(
            { ...NEW_ACCOUNT, roleIds: [] },
            ADMIN_A,
          ),
        ),
      ).resolves.toEqual(expect.objectContaining({ field: 'phone' }));
    });

    it('email ya registrado (chequeo previo) -> 409 field email', async () => {
      userRepository.findOne.mockResolvedValue({ id: 'otro' });

      await expect(
        conflictBodyOf(
          service.createAccountByAdmin(
            { ...NEW_ACCOUNT, roleIds: [] },
            ADMIN_A,
          ),
        ),
      ).resolves.toEqual(expect.objectContaining({ field: 'email' }));
    });

    it('PATCH con un RUT repetido -> 409 field rut (antes 400 "email")', async () => {
      existingUser('user-a', ORG_A);
      userRepository.save.mockRejectedValueOnce(
        duplicate('Key (rut)=(1-9) already exists.'),
      );

      await expect(
        conflictBodyOf(
          service.updateForActor('user-a', { rut: '1-9' }, ADMIN_A),
        ),
      ).resolves.toEqual(expect.objectContaining({ field: 'rut' }));
    });
  });

  it('corrección P5 (QA): la vista proyectada de GET /users no lista deshabilitados; la completa sí', async () => {
    const active = {
      id: 'u-1',
      name: 'Activa',
      family: null,
    } as unknown as User;
    const disabled = {
      id: 'u-2',
      name: 'Deshabilitada',
      family: null,
      deletedAt: new Date(),
    } as unknown as User;
    userRepository.find.mockResolvedValue([active, disabled]);
    const conserje = adminOf(ORG_A, {
      userId: 'conserje-a',
      permissionNames: new Set(['users.read', CONDOMINIUM_VIEW_ALL_PERMISSION]),
    });

    await expect(service.findAllForActor(conserje)).resolves.toEqual([
      { id: 'u-1', name: 'Activa', family: null },
    ]);
    await expect(service.findAllForActor(ADMIN_A)).resolves.toEqual([
      active,
      disabled,
    ]);
  });

  describe('corrección P5 (cyber N1): jerarquía sobre los roles ACTUALES del destino', () => {
    function systemRole(name: string): Role {
      const definition = DEFAULT_ROLES.find((role) => role.name === name);
      if (!definition) {
        throw new Error(`Rol de sistema inexistente: ${name}`);
      }
      return makeRole(`role-${name}`, name, definition.permissions);
    }

    function actorWithRole(userId: string, name: string): TenantActor {
      return adminOf(ORG_A, {
        userId,
        permissionNames: new Set(
          systemRole(name).permissions.map((p) => p.name),
        ),
      });
    }

    const DEVELOPER = () => actorWithRole('dev-a', 'Desarrollador');
    const ADMINISTRATOR = () => actorWithRole('admin-real-a', 'Administrador');

    it.each([
      [
        'PATCH',
        (svc: UsersService, a: TenantActor) =>
          svc.updateForActor('target', { name: 'X' }, a),
      ],
      [
        'disable',
        (svc: UsersService, a: TenantActor) => svc.disableForActor('target', a),
      ],
      [
        'enable',
        (svc: UsersService, a: TenantActor) => svc.enableForActor('target', a),
      ],
      [
        'DELETE',
        (svc: UsersService, a: TenantActor) => svc.removeForActor('target', a),
      ],
    ] as const)(
      'Desarrollador (con users.update y view-all) sobre el Administrador: %s -> 403 sin escribir',
      async (_operation, run) => {
        const target = existingUser('target', ORG_A, [
          systemRole('Administrador'),
        ]);
        target.deletedAt = new Date();

        await expect(run(service, DEVELOPER())).rejects.toThrow(
          ForbiddenException,
        );
        expect(userRepository.save).not.toHaveBeenCalled();
        expect(userRepository.softDelete).not.toHaveBeenCalled();
        expect(userRepository.restore).not.toHaveBeenCalled();
        expect(userRepository.delete).not.toHaveBeenCalled();
      },
    );

    it.each(['Conserje', 'Residente', 'Seguridad', 'Administrador'])(
      'Administrador sobre un %s: PATCH, disable y DELETE permitidos',
      async (roleName) => {
        existingUser('target', ORG_A, [systemRole(roleName)]);

        await service.updateForActor(
          'target',
          { name: 'Nuevo' },
          ADMINISTRATOR(),
        );
        await service.disableForActor('target', ADMINISTRATOR());
        await service.removeForActor('target', ADMINISTRATOR());

        expect(userRepository.save).toHaveBeenCalled();
        expect(userRepository.softDelete).toHaveBeenCalledWith('target');
        expect(userRepository.delete).not.toHaveBeenCalled();
      },
    );

    it('Administrador sobre otro Administrador: el email sigue siendo solo de la plataforma -> 403', async () => {
      const target = existingUser('target', ORG_A, [
        systemRole('Administrador'),
      ]);
      target.email = 'otro-admin@x.cl';

      await expect(
        service.updateForActor(
          'target',
          { email: 'mio@x.cl' },
          ADMINISTRATOR(),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('sobre sí mismo no aplica: editar sus datos (sin cambiar roles) está permitido', async () => {
      existingUser('dev-a', ORG_A, [systemRole('Desarrollador')]);

      await service.updateForActor('dev-a', { name: 'Yo' }, DEVELOPER());

      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Yo' }),
      );
    });

    it('el super-admin no tiene jerarquía', async () => {
      existingUser('target', ORG_A, [systemRole('Administrador')]);

      await service.disableForActor('target', SUPER_ADMIN);

      expect(userRepository.softDelete).toHaveBeenCalledWith('target');
    });
  });

  describe('cambio de correo propio pendiente (pending_email_changes)', () => {
    const DELETE_PENDING =
      'DELETE FROM "pending_email_changes" WHERE "userId" = $1';

    it('deshabilitar la cuenta borra su cambio de correo pendiente, aunque no se puedan cerrar las sesiones', async () => {
      existingUser('user-a', ORG_A);
      deleteUserSessions.mockRejectedValue(new Error('adapter down'));

      await service.disableForActor('user-a', ADMIN_A);

      expect(managerQuery).toHaveBeenCalledWith(DELETE_PENDING, ['user-a']);
    });

    it('clearPendingEmailChange no lanza si la base falla (la operación de quien llama ya está hecha)', async () => {
      managerQuery.mockRejectedValue(new Error('db down'));

      await expect(
        service.clearPendingEmailChange('user-a'),
      ).resolves.toBeUndefined();
    });

    describe('findPendingEmailChange', () => {
      it('devuelve la dirección nueva y el vencimiento, y solo consulta los vigentes', async () => {
        const expiresAt = new Date('2026-12-13T13:00:00.000Z');
        managerQuery.mockResolvedValue([{ newEmail: 'n@x.cl', expiresAt }]);

        await expect(service.findPendingEmailChange('user-a')).resolves.toEqual(
          { newEmail: 'n@x.cl', expiresAt },
        );

        const [sql, params] = managerQuery.mock.calls[0] as [string, string[]];
        expect(sql).toContain('"expiresAt" > now()');
        expect(params).toEqual(['user-a']);
      });

      it('sin cambio pendiente (o vencido) devuelve null', async () => {
        managerQuery.mockResolvedValue([]);

        await expect(
          service.findPendingEmailChange('user-a'),
        ).resolves.toBeNull();
      });

      it('si la base falla devuelve null: GET /auth/user no se cae por esto', async () => {
        managerQuery.mockRejectedValue(new Error('db down'));

        await expect(
          service.findPendingEmailChange('user-a'),
        ).resolves.toBeNull();
      });
    });

    describe('revokeSessionsExcept (cerrar las demás sesiones al confirmar)', () => {
      const FAILURE = 'no se pudieron cerrar';
      let listSessions: jest.Mock;
      let deleteSessions: jest.Mock;

      beforeEach(() => {
        listSessions = jest
          .fn()
          .mockResolvedValue([
            { token: 'tok-actual' },
            { token: 'tok-laptop' },
            { token: 'tok-celular' },
          ]);
        deleteSessions = jest.fn().mockResolvedValue(undefined);
        authContext = Promise.resolve({
          internalAdapter: { deleteUserSessions, listSessions, deleteSessions },
        });
      });

      it('sin sesión que conservar cierra TODAS (API de better-auth)', async () => {
        await service.revokeSessionsExcept('user-a', null, FAILURE);

        expect(deleteUserSessions).toHaveBeenCalledWith('user-a');
        expect(deleteSessions).not.toHaveBeenCalled();
      });

      it('con una sesión que conservar cierra todas las demás y NUNCA la conservada', async () => {
        await service.revokeSessionsExcept('user-a', 'tok-actual', FAILURE);

        expect(listSessions).toHaveBeenCalledWith('user-a');
        expect(deleteSessions).toHaveBeenCalledWith([
          'tok-laptop',
          'tok-celular',
        ]);
        expect(deleteUserSessions).not.toHaveBeenCalled();
      });

      it('si la sesión conservada es la única, no borra nada', async () => {
        listSessions.mockResolvedValue([{ token: 'tok-actual' }]);

        await service.revokeSessionsExcept('user-a', 'tok-actual', FAILURE);

        expect(deleteSessions).not.toHaveBeenCalled();
      });

      it('si better-auth falla, borra de la tabla session todas menos la conservada', async () => {
        listSessions.mockRejectedValue(new Error('adapter down'));

        await service.revokeSessionsExcept('user-a', 'tok-actual', FAILURE);

        expect(managerQuery).toHaveBeenCalledWith(
          'DELETE FROM "session" WHERE "userId" = $1 AND "token" <> $2',
          ['user-a', 'tok-actual'],
        );
      });

      it('si ninguna vía funciona: 500 con el mensaje indicado', async () => {
        listSessions.mockRejectedValue(new Error('adapter down'));
        managerQuery.mockRejectedValue(new Error('db down'));

        await expect(
          service.revokeSessionsExcept('user-a', 'tok-actual', FAILURE),
        ).rejects.toThrow(FAILURE);
      });
    });
  });

  it('isActiveMemberOfOrganization delega en las membresías', async () => {
    membership.isActiveMember.mockResolvedValue(false);

    await expect(
      service.isActiveMemberOfOrganization('user-a', ORG_A),
    ).resolves.toBe(false);
    expect(membership.isActiveMember).toHaveBeenCalledWith('user-a', ORG_A);
  });

  describe('identidad con el UUID de la URL en mayúsculas (Postgres lo resuelve igual)', () => {
    /** UUID real con letras a-f: en mayúsculas difiere del de la sesión. */
    const OWN_ID = 'abcdef12-3456-4789-abcd-ef0123456789';
    const OWN_ID_UPPER = OWN_ID.toUpperCase();
    const actorWithUuid = adminOf(ORG_A, { userId: OWN_ID });
    const superWithUuid: TenantActor = { ...SUPER_ADMIN, userId: OWN_ID };

    /** Como Postgres: el tipo uuid no distingue mayúsculas. */
    function ownRow(roles: Role[] = [RESIDENT_ROLE]): User {
      memberships[OWN_ID] = ORG_A;
      memberships[OWN_ID_UPPER] = ORG_A; // la consulta real a Postgres tampoco distingue
      const user = {
        id: OWN_ID,
        name: 'yo',
        email: 'yo@x.cl',
        emailVerified: true,
        roles,
      } as User;
      userRepository.findOne.mockImplementation(
        (options: { where: { id?: string } }) =>
          Promise.resolve(
            options.where.id?.toLowerCase() === OWN_ID ? user : null,
          ),
      );
      return user;
    }

    it('el fixture sí cambia al subir a mayúsculas', () => {
      expect(OWN_ID_UPPER).not.toBe(OWN_ID);
    });

    it('cambiar el PROPIO correo con el id en mayúsculas sigue siendo 400, incluso para el super-admin', async () => {
      const user = ownRow();
      for (const actor of [actorWithUuid, superWithUuid]) {
        await expect(
          service.updateForActor(OWN_ID_UPPER, { email: 'otro@x.cl' }, actor),
        ).rejects.toThrow(OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE);
      }
      expect(user.email).toBe('yo@x.cl');
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('cambiar sus PROPIOS roles con el id en mayúsculas sigue siendo 403 (self-role-change)', async () => {
      ownRow([RESIDENT_ROLE]);

      await expect(
        service.updateForActor(OWN_ID_UPPER, { roleIds: [] }, actorWithUuid),
      ).rejects.toThrow('No puedes cambiar tus propios roles');
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('deshabilitar o borrar la PROPIA cuenta con el id en mayúsculas sigue siendo 403', async () => {
      ownRow();

      await expect(
        service.disableForActor(OWN_ID_UPPER, actorWithUuid),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.removeForActor(OWN_ID_UPPER, superWithUuid),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.assertCanAnonymizeForActor(OWN_ID_UPPER, actorWithUuid),
      ).rejects.toThrow(ForbiddenException);
      expect(userRepository.softDelete).not.toHaveBeenCalled();
    });
  });
});
