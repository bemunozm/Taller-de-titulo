import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { UsersService } from '../users/users.service';
import type { Family } from './entities/family.entity';
import {
  HouseholdService,
  INVITE_OWN_MEMBER_PERMISSION,
} from './household.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const FAMILY_ID = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const HEAD_ID = 'head-1';
const MEMBER_ID = 'member-1';

function actorOf(
  userId: string,
  overrides: Partial<TenantActor> = {},
): TenantActor {
  return {
    userId,
    organizationId: ORG_A,
    isSuperAdmin: false,
    familyId: FAMILY_ID,
    permissionNames: new Set(['families.read', INVITE_OWN_MEMBER_PERMISSION]),
    ...overrides,
  };
}

function familyRow(overrides: Partial<Family> = {}): Family {
  return {
    id: FAMILY_ID,
    organizationId: ORG_A,
    name: 'Familia Pérez',
    headUserId: HEAD_ID,
    unit: { id: 'unit-1', identifier: 'Casa 12', type: 'casa', number: '12' },
    ...overrides,
  } as Family;
}

describe('HouseholdService', () => {
  let familyRepository: { findOne: jest.Mock };
  let query: jest.Mock;
  let transactionQuery: jest.Mock;
  let usersService: { resendHouseholdActivation: jest.Mock };
  let config: { get: jest.Mock };
  let service: HouseholdService;

  const invitationRows = [
    {
      id: 'inv-1',
      name: 'Luis',
      email: 'luis@x.cl',
      status: 'pending',
      createdAt: new Date('2026-12-01T10:00:00Z'),
      decidedAt: null,
      rejectionReason: null,
    },
    {
      id: 'inv-2',
      name: null,
      email: null,
      status: 'rejected',
      createdAt: new Date('2026-11-01T10:00:00Z'),
      decidedAt: new Date('2026-11-02T10:00:00Z'),
      rejectionReason: 'Ya tiene cuenta',
    },
  ];

  const memberRows = [
    {
      id: HEAD_ID,
      name: 'Rosa',
      email: 'rosa@x.cl',
      emailVerified: true,
      deletedAt: null,
    },
    {
      id: MEMBER_ID,
      name: 'Pedro',
      email: 'pedro@x.cl',
      emailVerified: false,
      deletedAt: null,
    },
    {
      id: 'member-2',
      name: 'Ana',
      email: 'ana@x.cl',
      emailVerified: true,
      deletedAt: new Date(),
    },
  ];

  beforeEach(() => {
    familyRepository = { findOne: jest.fn().mockResolvedValue(familyRow()) };
    query = jest.fn((sql: string) => {
      if (
        sql.includes('FROM "user"') &&
        sql.includes('"familyId" = $1 AND "anonymizedAt"')
      ) {
        return Promise.resolve(memberRows);
      }
      if (
        sql.includes('FROM "household_invitations"') &&
        sql.includes('LIMIT')
      ) {
        return Promise.resolve(invitationRows);
      }
      if (sql.includes('AS "members"')) {
        return Promise.resolve([{ members: 2, pending: 1 }]);
      }
      return Promise.resolve([{ ok: 1, name: 'Rosa' }]);
    });
    transactionQuery = jest.fn((sql: string) => {
      if (sql.includes('SELECT "headUserId"')) {
        return Promise.resolve([{ headUserId: 'old-head' }]);
      }
      if (sql.includes('AS "cancelled"')) {
        return Promise.resolve([{ cancelled: 0 }]);
      }
      return Promise.resolve([{ ok: 1 }]);
    });
    usersService = {
      resendHouseholdActivation: jest.fn().mockResolvedValue({
        message: 'ok',
        activationEmailSent: true,
        activationEmailSentAt: new Date(),
      }),
    };
    config = { get: jest.fn() };
    const dataSource = {
      query,
      transaction: jest.fn(
        (work: (manager: { query: jest.Mock }) => Promise<unknown>) =>
          work({ query: transactionQuery }),
      ),
    };
    service = new HouseholdService(
      familyRepository as unknown as Repository<Family>,
      dataSource as unknown as DataSource,
      usersService as unknown as UsersService,
      config as unknown as ConfigService,
    );
  });

  describe('getMine', () => {
    it('devuelve la forma del contrato para el titular, con correos y estados', async () => {
      const view = await service.getMine(actorOf(HEAD_ID));

      expect(view).toEqual({
        id: FAMILY_ID,
        name: 'Familia Pérez',
        unit: {
          id: 'unit-1',
          identifier: 'Casa 12',
          type: 'casa',
          number: '12',
        },
        headUserId: HEAD_ID,
        canInvite: true,
        maxMembers: 10,
        // 2 miembros vigentes (el deshabilitado NO cuenta) + 1 solicitud pendiente.
        currentMembers: 3,
        pendingInvitations: 1,
        invitations: [
          {
            id: 'inv-1',
            name: 'Luis',
            email: 'luis@x.cl',
            status: 'pending',
            createdAt: new Date('2026-12-01T10:00:00Z'),
            decidedAt: null,
            rejectionReason: null,
          },
          {
            id: 'inv-2',
            name: 'Dato eliminado',
            email: 'Dato eliminado',
            status: 'rejected',
            createdAt: new Date('2026-11-01T10:00:00Z'),
            decidedAt: new Date('2026-11-02T10:00:00Z'),
            rejectionReason: 'Ya tiene cuenta',
          },
        ],
        members: [
          {
            id: HEAD_ID,
            name: 'Rosa',
            email: 'rosa@x.cl',
            status: 'active',
            isHead: true,
          },
          {
            id: MEMBER_ID,
            name: 'Pedro',
            email: 'pedro@x.cl',
            status: 'pending',
            isHead: false,
          },
          {
            id: 'member-2',
            name: 'Ana',
            // Deshabilitada: ya no hay para qué reenviarle nada, el correo no se muestra.
            email: null,
            status: 'disabled',
            isHead: false,
          },
        ],
      });
    });

    it('un miembro que no es titular: canInvite=false, solo su propio correo, sin deshabilitados ni solicitudes', async () => {
      const view = await service.getMine(actorOf(MEMBER_ID));

      expect(view.canInvite).toBe(false);
      expect(view.members.map((member) => member.email)).toEqual([
        null,
        'pedro@x.cl',
      ]);
      expect(view.members.map((member) => member.status)).not.toContain(
        'disabled',
      );
      expect(view.invitations).toEqual([]);
      // El conteo es agregado: lo ve cualquier miembro.
      expect(view.pendingInvitations).toBe(1);
      expect(view.currentMembers).toBe(3);
    });

    it('el titular ve el correo SOLO de las cuentas pendientes de activación (y el suyo)', async () => {
      const view = await service.getMine(actorOf(HEAD_ID));

      expect(view.members.map((member) => [member.id, member.email])).toEqual([
        [HEAD_ID, 'rosa@x.cl'],
        [MEMBER_ID, 'pedro@x.cl'],
        ['member-2', null],
      ]);
    });

    it('un titular que además tiene a otro miembro ACTIVO no ve el correo de ese miembro', async () => {
      memberRows.splice(1, 0, {
        id: 'member-3',
        name: 'Carla',
        email: 'carla@x.cl',
        emailVerified: true,
        deletedAt: null,
      } as (typeof memberRows)[number]);

      const view = await service.getMine(actorOf(HEAD_ID));

      expect(
        view.members.find((member) => member.id === 'member-3')?.email,
      ).toBeNull();
      memberRows.splice(1, 1);
    });

    it('el titular sin el permiso no puede invitar (canInvite=false)', async () => {
      const view = await service.getMine(
        actorOf(HEAD_ID, { permissionNames: new Set(['families.read']) }),
      );

      expect(view.canInvite).toBe(false);
    });

    it('lee FAMILY_MAX_MEMBERS', async () => {
      config.get.mockReturnValue('4');

      expect((await service.getMine(actorOf(HEAD_ID))).maxMembers).toBe(4);
    });

    it('la familia sale de la SESIÓN y se acota a su condominio', async () => {
      await service.getMine(actorOf(HEAD_ID));

      expect(familyRepository.findOne).toHaveBeenCalledWith({
        where: { id: FAMILY_ID, organizationId: ORG_A },
      });
    });

    it('sin familia o sin condominio: 404', async () => {
      await expect(
        service.getMine(actorOf(HEAD_ID, { familyId: null })),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.getMine(actorOf(HEAD_ID, { organizationId: null })),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(familyRepository.findOne).not.toHaveBeenCalled();
    });

    it('familia de otro condominio o eliminada (la consulta no la encuentra): 404', async () => {
      familyRepository.findOne.mockResolvedValue(null);

      await expect(service.getMine(actorOf(HEAD_ID))).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('resendActivation', () => {
    it('el titular reenvía a un miembro de SU familia', async () => {
      await service.resendActivation(actorOf(HEAD_ID), MEMBER_ID);

      expect(usersService.resendHouseholdActivation).toHaveBeenCalledWith({
        familyId: FAMILY_ID,
        organizationId: ORG_A,
        userId: MEMBER_ID,
        head: { id: HEAD_ID, name: 'Rosa' },
      });
    });

    it('un no titular: 403', async () => {
      await expect(
        service.resendActivation(actorOf(MEMBER_ID), MEMBER_ID),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(usersService.resendHouseholdActivation).not.toHaveBeenCalled();
    });
  });

  describe('setHead', () => {
    const family = { id: FAMILY_ID, organizationId: ORG_A };

    it('deja al miembro activo como titular y devuelve el anterior', async () => {
      const result = await service.setHead(family, MEMBER_ID);

      expect(result).toEqual({ previousHeadUserId: 'old-head' });
      expect(transactionQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "families" SET "headUserId" = $2'),
        [FAMILY_ID, MEMBER_ID],
      );
    });

    it('userId null deja la familia sin titular sin validar miembros', async () => {
      const result = await service.setHead(family, null);

      expect(result).toEqual({ previousHeadUserId: 'old-head' });
      expect(query).not.toHaveBeenCalled();
      expect(transactionQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE "families" SET "headUserId" = $2'),
        [FAMILY_ID, null],
      );
    });

    it('quien no es miembro activo de la familia: 400 y no escribe', async () => {
      query.mockResolvedValue([]);

      await expect(service.setHead(family, 'otro')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(transactionQuery).not.toHaveBeenCalled();
    });

    it('miembro de otro condominio: 400', async () => {
      query.mockResolvedValue([{ ok: 1 }]);
      // `isActiveMemberOfOrganization` consulta `member`: sin filas.
      query.mockImplementation((sql: string) =>
        Promise.resolve(sql.includes('FROM member m') ? [] : [{ ok: 1 }]),
      );

      await expect(service.setHead(family, MEMBER_ID)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(transactionQuery).not.toHaveBeenCalled();
    });

    it('si el miembro salió de la familia entre la validación y el bloqueo: 400', async () => {
      transactionQuery.mockImplementation((sql: string) =>
        Promise.resolve(
          sql.includes('FOR UPDATE') && sql.includes('"user"') ? [] : [],
        ),
      );

      await expect(service.setHead(family, MEMBER_ID)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('una familia sin condominio no admite titular (400)', async () => {
      await expect(
        service.setHead({ id: FAMILY_ID, organizationId: null }, MEMBER_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
