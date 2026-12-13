import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { NotificationsService } from '../notifications/notifications.service';
import { FAMILY_FULL_MESSAGE } from '../users/users.service';
import type { UsersService } from '../users/users.service';
import { HouseholdInvitationStatus } from './entities/household-invitation.entity';
import {
  HouseholdInvitationsService,
  INVITATION_EXPIRATION_DAYS,
  HOUSEHOLD_BUSY_MESSAGE,
  HOUSEHOLD_UNAVAILABLE_MESSAGE,
  INVITATION_NOT_PENDING_MESSAGE,
  normalizeInvitationInput,
  REQUESTER_NOT_HEAD_MESSAGE,
} from './household-invitations.service';
import type { HouseholdService } from './household.service';
import type { MailService } from '../mail/mail.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '9c8b7a65-4d3e-4c2b-8a1f-0e9d8c7b6a50';
const FAMILY_ID = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';
const INVITATION_ID = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const HEAD = { id: 'head-1', name: 'Rosa Titular' };
const T0 = new Date('2026-12-01T10:00:00.000Z');

const DTO = {
  rut: '11.222.333-9',
  name: '  Pedro   Pérez ',
  email: ' Pedro@Correo.CL ',
  phone: '+56911112222',
  age: 40,
};

function headActor(): TenantActor {
  return {
    userId: HEAD.id,
    organizationId: ORG_A,
    isSuperAdmin: false,
    familyId: FAMILY_ID,
    permissionNames: new Set(['families.invite-own-member', 'families.read']),
  };
}

function adminActor(overrides: Partial<TenantActor> = {}): TenantActor {
  return {
    userId: 'admin-1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set(['users.create']),
    ...overrides,
  };
}

/** Fila de `household_invitations` tal como la devuelve Postgres. */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: INVITATION_ID,
    organizationId: ORG_A,
    familyId: FAMILY_ID,
    requestedById: HEAD.id,
    rut: '11.222.333-9',
    name: 'Pedro Pérez',
    email: 'pedro@correo.cl',
    phone: '+56911112222',
    age: 40,
    status: 'pending',
    decidedById: null,
    decidedAt: null,
    rejectionReason: null,
    createdUserId: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

describe('HouseholdInvitationsService', () => {
  let queries: Array<{ sql: string; params: unknown[] }>;
  let occupancy: { members: number; pending: number };
  let duplicateFields: string[];
  let familyLocked: boolean;
  /** Titular que tiene la familia bloqueada (`families.headUserId`). */
  let familyHead: string | null;
  /** ¿La cuenta del titular sigue activa y en esa familia? */
  let headActive: boolean;
  let insertError: Error | undefined;
  let onQuery: (sql: string, params: unknown[]) => unknown;
  let householdService: { requireHead: jest.Mock; maxMembers: jest.Mock };
  let usersService: {
    findResidentRole: jest.Mock;
    createAccountByAdminWithStatus: jest.Mock;
    findOrganizationName: jest.Mock;
    sendActivationEmail: jest.Mock;
    discardProvisionedAccount: jest.Mock;
  };
  let notify: jest.Mock;
  let householdRequestNotApproved: jest.Mock;
  let auditLog: jest.Mock;
  let service: HouseholdInvitationsService;

  function run(sql: string, params: unknown[]): Promise<unknown> {
    queries.push({ sql, params });
    const custom = onQuery(sql, params);
    if (custom !== undefined) {
      return Promise.resolve(custom);
    }
    if (sql.includes('FROM "families"') && sql.includes('FOR NO KEY UPDATE')) {
      return Promise.resolve(
        familyLocked ? [{ headUserId: familyHead, active: true }] : [],
      );
    }
    if (sql.startsWith('SELECT 1 AS "ok" FROM "user"')) {
      return Promise.resolve(headActive ? [{ ok: 1 }] : []);
    }
    if (sql.includes('AS "members"')) {
      return Promise.resolve([
        { members: occupancy.members, pending: occupancy.pending },
      ]);
    }
    if (sql.includes('SELECT "field" FROM')) {
      return Promise.resolve(duplicateFields.map((field) => ({ field })));
    }
    if (sql.includes('INSERT INTO "household_invitations"')) {
      return insertError
        ? Promise.reject(insertError)
        : Promise.resolve([row()]);
    }
    if (sql.includes('SELECT "name" FROM "user"')) {
      return Promise.resolve([{ name: HEAD.name }]);
    }
    return Promise.resolve([]);
  }

  beforeEach(() => {
    queries = [];
    occupancy = { members: 2, pending: 0 };
    duplicateFields = [];
    familyLocked = true;
    familyHead = HEAD.id;
    headActive = true;
    insertError = undefined;
    onQuery = () => undefined;
    householdService = {
      requireHead: jest.fn().mockResolvedValue({
        family: {
          id: FAMILY_ID,
          organizationId: ORG_A,
          name: 'Familia Pérez',
        },
        head: HEAD,
      }),
      maxMembers: jest.fn().mockReturnValue(10),
    };
    usersService = {
      findResidentRole: jest.fn().mockResolvedValue({ id: 'role-residente' }),
      createAccountByAdminWithStatus: jest.fn().mockResolvedValue({
        user: {
          id: 'new-user',
          name: 'Pedro Pérez',
          email: 'pedro@correo.cl',
        },
        activationEmailSent: true,
        householdHead: null,
      }),
      findOrganizationName: jest.fn().mockResolvedValue('San Lorenzo'),
      sendActivationEmail: jest.fn().mockResolvedValue(true),
      discardProvisionedAccount: jest.fn().mockResolvedValue(undefined),
    };
    notify = jest.fn().mockResolvedValue([]);
    householdRequestNotApproved = jest.fn().mockResolvedValue(undefined);
    auditLog = jest.fn().mockResolvedValue(undefined);
    const dataSource = {
      query: jest.fn(run),
      transaction: jest.fn((work: (manager: unknown) => Promise<unknown>) =>
        work({ query: jest.fn(run) }),
      ),
    };
    service = new HouseholdInvitationsService(
      dataSource as unknown as DataSource,
      householdService as unknown as HouseholdService,
      usersService as unknown as UsersService,
      { notify } as unknown as NotificationsService,
      { log: auditLog } as unknown as AuditService,
      { householdRequestNotApproved } as unknown as MailService,
    );
  });

  describe('normalizeInvitationInput', () => {
    it('formatea el RUT, normaliza correo y nombre, y calcula la clave de comparación', () => {
      expect(normalizeInvitationInput(DTO)).toEqual({
        rut: '11.222.333-9',
        rutKey: '112223339',
        name: 'Pedro Pérez',
        email: 'pedro@correo.cl',
        phone: '+56911112222',
        age: 40,
      });
      expect(normalizeInvitationInput({ ...DTO, rut: '11222333-9' }).rut).toBe(
        '11.222.333-9',
      );
    });

    it('un RUT con dígito verificador incorrecto: 400', () => {
      expect(() =>
        normalizeInvitationInput({ ...DTO, rut: '11.222.333-4' }),
      ).toThrow(new BadRequestException('El RUT no es válido'));
    });

    it('nombre solo de espacios: 400', () => {
      expect(() => normalizeInvitationInput({ ...DTO, name: '   ' })).toThrow(
        BadRequestException,
      );
    });

    it('teléfono y edad opcionales quedan en null', () => {
      expect(
        normalizeInvitationInput({
          rut: DTO.rut,
          name: 'A B',
          email: 'a@b.cl',
        }),
      ).toMatchObject({ phone: null, age: null });
    });
  });

  describe('request (titular)', () => {
    it('crea la solicitud pendiente con la familia y el titular de la SESIÓN y avisa a la administración', async () => {
      const record = await service.request(headActor(), DTO);

      expect(householdService.requireHead).toHaveBeenCalledWith(headActor());
      const insert = queries.find((q) =>
        q.sql.includes('INSERT INTO "household_invitations"'),
      );
      expect(insert?.params).toEqual([
        ORG_A,
        FAMILY_ID,
        HEAD.id,
        '11.222.333-9',
        'Pedro Pérez',
        'pedro@correo.cl',
        '+56911112222',
        40,
      ]);
      expect(record).toMatchObject({
        id: INVITATION_ID,
        status: HouseholdInvitationStatus.PENDING,
      });
      expect(notify).toHaveBeenCalledTimes(1);
      const [input] = notify.mock.calls[0] as [Record<string, unknown>];
      expect(input).toMatchObject({
        eventKey: 'household-invitation.requested',
        recipients: { organizationId: ORG_A },
        routeParams: { invitationId: INVITATION_ID },
        data: { invitationId: INVITATION_ID, familyId: FAMILY_ID },
      });
      // El aviso no lleva RUT, correo ni teléfono del invitado.
      const serialized = JSON.stringify(input);
      expect(serialized).not.toContain('11.222.333');
      expect(serialized).not.toContain('pedro@correo.cl');
      expect(serialized).not.toContain('+56911112222');
    });

    it('bloquea la fila de la familia ANTES de contar y de insertar (serializa solicitudes del mismo hogar)', async () => {
      await service.request(headActor(), DTO);

      const order = queries.map((q) =>
        q.sql.includes('FOR NO KEY UPDATE')
          ? 'lock'
          : q.sql.includes('AS "members"')
            ? 'count'
            : q.sql.includes('INSERT')
              ? 'insert'
              : 'other',
      );
      expect(order.indexOf('lock')).toBeLessThan(order.indexOf('count'));
      expect(order.indexOf('count')).toBeLessThan(order.indexOf('insert'));
    });

    it('RUT inválido: 400 antes de tocar la base', async () => {
      await expect(
        service.request(headActor(), { ...DTO, rut: '11.222.333-4' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(queries).toHaveLength(0);
    });

    it('no titular o sin permiso: 403 y no escribe nada', async () => {
      householdService.requireHead.mockRejectedValue(new ForbiddenException());

      await expect(service.request(headActor(), DTO)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(queries).toHaveLength(0);
      expect(notify).not.toHaveBeenCalled();
    });

    it('familia sin condominio: 403', async () => {
      householdService.requireHead.mockResolvedValue({
        family: { id: FAMILY_ID, organizationId: null, name: 'F' },
        head: HEAD,
      });

      await expect(service.request(headActor(), DTO)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('familia que ya no existe al bloquear: 403', async () => {
      familyLocked = false;

      await expect(service.request(headActor(), DTO)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('quien pide dejó de ser el titular entre la validación y el lock: 403 y no inserta', async () => {
      familyHead = 'otro-titular';

      await expect(service.request(headActor(), DTO)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(queries.some((q) => q.sql.includes('INSERT INTO'))).toBe(false);
    });

    it('el lock de la familia es FOR NO KEY UPDATE (no FOR UPDATE: no choca con el FOR KEY SHARE de las FK)', async () => {
      await service.request(headActor(), DTO);

      const lock = queries.find((q) => q.sql.includes('FROM "families"'));
      expect(lock?.sql).toContain('FOR NO KEY UPDATE');
      expect(lock?.sql).not.toMatch(/FOR UPDATE/);
    });

    it('el aviso a administración no lleva el nombre del invitado y va a quienes pueden aprobar', async () => {
      await service.request(headActor(), DTO);

      const [input] = notify.mock.calls[0] as [{ message: string }];
      expect(input.message).not.toContain('Pedro');
      expect(input.message).toContain(HEAD.name);
    });

    it('tope: los miembros vigentes MÁS las solicitudes pendientes cuentan (8 + 2 con tope 10 = lleno, 400)', async () => {
      occupancy = { members: 8, pending: 2 };

      const failure = await service
        .request(headActor(), DTO)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as BadRequestException).message).toBe(
        FAMILY_FULL_MESSAGE,
      );
      expect(queries.some((q) => q.sql.includes('INSERT INTO'))).toBe(false);
    });

    it('con un cupo libre (8 + 1 con tope 10) sí crea', async () => {
      occupancy = { members: 8, pending: 1 };

      await expect(service.request(headActor(), DTO)).resolves.toBeDefined();
    });

    it.each([
      [['rut'], 'rut'],
      [['email'], 'email'],
      [['email', 'rut'], 'rut'],
    ])(
      'duplicado dentro del PROPIO hogar (%j): 409 con field=%s',
      async (fields, expected) => {
        duplicateFields = fields;

        const failure = await service
          .request(headActor(), DTO)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          statusCode: 409,
          field: expected,
        });
        expect(queries.some((q) => q.sql.includes('INSERT INTO'))).toBe(false);
      },
    );

    it('SIN oráculo de existencia: toda consulta a "user" se acota a la familia del titular (nunca busca por RUT/correo/teléfono global)', async () => {
      await service.request(headActor(), DTO);

      const userQueries = queries.filter((q) => q.sql.includes('FROM "user"'));
      expect(userQueries.length).toBeGreaterThan(0);
      for (const query of userQueries) {
        // `SELECT "name" FROM "user" WHERE "id" = $1` es solo el nombre del titular.
        if (query.sql.includes('SELECT "name" FROM "user"')) {
          continue;
        }
        expect(query.sql).toContain('"familyId" = $1');
        expect(query.params[0]).toBe(FAMILY_ID);
      }
    });

    it.each([
      ['UQ_household_invitations_pending_email', 'email'],
      ['UQ_household_invitations_pending_rut', 'rut'],
    ])(
      'dos solicitudes simultáneas: la violación del índice parcial %s llega como 409 field=%s',
      async (constraint, field) => {
        insertError = Object.assign(new Error('duplicate key'), {
          code: '23505',
          constraint,
        });

        const failure = await service
          .request(headActor(), DTO)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          field,
        });
      },
    );

    it('otro error de la base se propaga sin convertirse en 409', async () => {
      insertError = new Error('db down');

      await expect(service.request(headActor(), DTO)).rejects.toThrow(
        'db down',
      );
    });

    it('si el aviso a la administración falla, la solicitud igual queda creada', async () => {
      notify.mockRejectedValue(new Error('push down'));

      await expect(service.request(headActor(), DTO)).resolves.toMatchObject({
        id: INVITATION_ID,
      });
    });
  });

  describe('cancel (titular)', () => {
    it('cancela una solicitud pendiente de SU hogar con un UPDATE condicionado a pending', async () => {
      onQuery = (sql) =>
        sql.includes('SET "status" = \'cancelled\'')
          ? [row({ status: 'cancelled', decidedAt: T0 })]
          : undefined;

      const result = await service.cancel(headActor(), INVITATION_ID);

      expect(result).toMatchObject({ status: 'cancelled', decidedAt: T0 });
      const update = queries.find((q) =>
        q.sql.includes('SET "status" = \'cancelled\''),
      );
      expect(update?.sql).toContain(`"status" = 'pending'`);
      expect(update?.params).toEqual([INVITATION_ID, FAMILY_ID]);
    });

    it('una solicitud de otro hogar (o inexistente): 404', async () => {
      await expect(
        service.cancel(headActor(), INVITATION_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('una solicitud que ya no está pendiente: 409', async () => {
      onQuery = (sql) =>
        sql.startsWith('SELECT 1 AS "ok" FROM "household_invitations"')
          ? [{ ok: 1 }]
          : undefined;

      const failure = await service
        .cancel(headActor(), INVITATION_ID)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).message).toBe(
        INVITATION_NOT_PENDING_MESSAGE,
      );
    });

    it('no titular: 403', async () => {
      householdService.requireHead.mockRejectedValue(new ForbiddenException());

      await expect(
        service.cancel(headActor(), INVITATION_ID),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('list (administración)', () => {
    beforeEach(() => {
      onQuery = (sql) => {
        if (sql.includes('unnest(')) {
          return [{ familyId: FAMILY_ID, members: 4, pending: 2 }];
        }
        if (sql.includes('count(*)::int')) {
          return [{ total: 3 }];
        }
        if (sql.includes('"familyName"')) {
          return [
            row({
              familyName: 'Familia Pérez',
              unitId: 'unit-1',
              unitIdentifier: 'Casa 12',
              requestedByName: HEAD.name,
              decidedById: 'admin-1',
              decidedByName: 'Admin',
              status: 'approved',
              decidedAt: T0,
              createdUserId: 'new-user',
            }),
          ];
        }
        return undefined;
      };
    });

    it('acota al condominio del actor y devuelve la forma del contrato', async () => {
      const result = await service.list(adminActor(), {
        status: HouseholdInvitationStatus.APPROVED,
        familyId: FAMILY_ID,
        page: 2,
        limit: 10,
      });

      expect(result).toEqual({
        items: [
          {
            id: INVITATION_ID,
            family: {
              id: FAMILY_ID,
              name: 'Familia Pérez',
              unit: { id: 'unit-1', identifier: 'Casa 12' },
            },
            requestedBy: { id: HEAD.id, name: HEAD.name },
            rut: '11.222.333-9',
            name: 'Pedro Pérez',
            email: 'pedro@correo.cl',
            phone: '+56911112222',
            age: 40,
            status: 'approved',
            createdAt: T0,
            decidedAt: T0,
            decidedBy: { id: 'admin-1', name: 'Admin' },
            rejectionReason: null,
            createdUserId: 'new-user',
            // 4 miembros vigentes + 2 solicitudes pendientes = 6 ocupan cupo.
            household: {
              currentMembers: 6,
              maxMembers: 10,
              pendingInvitations: 2,
            },
          },
        ],
        total: 3,
        page: 2,
        limit: 10,
      });
      const select = queries.find((q) => q.sql.includes('"familyName"'));
      expect(select?.sql).toContain('i."organizationId" = $1');
      expect(select?.sql).toContain('i."status" = $2');
      expect(select?.sql).toContain('i."familyId" = $3');
      expect(select?.params).toEqual([ORG_A, 'approved', FAMILY_ID, 10, 10]);
    });

    it('la ocupación de todas las familias de la página sale de UNA sola consulta (sin N+1)', async () => {
      const OTHER = '5e6f7a8b-1c2d-4e3f-9a4b-5c6d7e8f9012';
      onQuery = (sql) => {
        if (sql.includes('unnest(')) {
          return [
            { familyId: FAMILY_ID, members: 1, pending: 0 },
            { familyId: OTHER, members: 3, pending: 1 },
          ];
        }
        if (sql.includes('count(*)::int')) {
          return [{ total: 3 }];
        }
        if (sql.includes('"familyName"')) {
          return [
            row({ id: 'i-1', familyName: 'A' }),
            row({ id: 'i-2', familyName: 'A' }),
            row({ id: 'i-3', familyId: OTHER, familyName: 'B' }),
          ];
        }
        return undefined;
      };

      const { items } = await service.list(adminActor(), {});

      const occupancyQueries = queries.filter((q) => q.sql.includes('unnest('));
      expect(occupancyQueries).toHaveLength(1);
      // Ids sin repetir.
      expect(occupancyQueries[0].params).toEqual([[FAMILY_ID, OTHER]]);
      expect(items.map((i) => i.household)).toEqual([
        {
          currentMembers: 1,
          maxMembers: 10,
          pendingInvitations: 0,
        },
        {
          currentMembers: 1,
          maxMembers: 10,
          pendingInvitations: 0,
        },
        {
          currentMembers: 4,
          maxMembers: 10,
          pendingInvitations: 1,
        },
      ]);
    });

    it('household es null si la familia ya no existe (sin fila o eliminada) y no se consulta su ocupación', async () => {
      onQuery = (sql) => {
        if (sql.includes('unnest(')) {
          return [];
        }
        if (sql.includes('count(*)::int')) {
          return [{ total: 2 }];
        }
        if (sql.includes('"familyName"')) {
          return [
            row({ id: 'i-1', familyName: null }),
            row({
              id: 'i-2',
              familyName: 'Eliminada',
              familyDeletedAt: new Date('2026-12-02T00:00:00.000Z'),
            }),
          ];
        }
        return undefined;
      };

      const { items } = await service.list(adminActor(), {});

      expect(items.map((i) => i.household)).toEqual([null, null]);
      expect(queries.some((q) => q.sql.includes('unnest('))).toBe(false);
    });

    it('un actor sin condominio (y no super-admin): 403', async () => {
      await expect(
        service.list(adminActor({ organizationId: null }), {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('el super-admin ve todos los condominios (sin filtro de organización)', async () => {
      await service.list(
        adminActor({ organizationId: null, isSuperAdmin: true }),
        {},
      );

      const select = queries.find((q) => q.sql.includes('"familyName"'));
      expect(select?.sql).not.toContain('"organizationId" = ');
    });

    it('las pendientes salen de la más antigua a la más nueva; el resto al revés', async () => {
      await service.list(adminActor(), {
        status: HouseholdInvitationStatus.PENDING,
      });
      await service.list(adminActor(), {});

      const selects = queries.filter((q) => q.sql.includes('"familyName"'));
      expect(selects[0].sql).toContain('ORDER BY i."createdAt" ASC');
      expect(selects[1].sql).toContain('ORDER BY i."createdAt" DESC');
    });

    it('una solicitud con datos depurados sale con nulls (no rompe)', async () => {
      onQuery = (sql) => {
        if (sql.includes('count(*)::int')) {
          return [{ total: 1 }];
        }
        if (sql.includes('"familyName"')) {
          return [
            row({
              rut: null,
              name: null,
              email: null,
              phone: null,
              age: null,
              requestedById: null,
              familyName: 'F',
            }),
          ];
        }
        return undefined;
      };

      const { items } = await service.list(adminActor(), {});

      expect(items[0]).toMatchObject({
        rut: null,
        name: null,
        email: null,
        requestedBy: null,
        family: { unit: null },
      });
    });
  });

  describe('approve (administración)', () => {
    /** La solicitud bloqueada y lo que devuelve cada paso de la transacción. */
    function approveSetup(locked: Record<string, unknown> = row()): void {
      onQuery = (sql) => {
        if (
          sql.includes('FROM "household_invitations" WHERE "id" = $1') &&
          !sql.includes('FOR UPDATE')
        ) {
          return [locked];
        }
        if (sql.includes('SET "status" = \'approved\'')) {
          return [
            row({
              status: 'approved',
              decidedById: 'admin-1',
              decidedAt: T0,
              createdUserId: 'new-user',
            }),
          ];
        }
        if (sql.includes('"familyName"')) {
          return [
            row({
              status: 'approved',
              familyName: 'Familia Pérez',
              requestedByName: HEAD.name,
              decidedById: 'admin-1',
              decidedByName: 'Admin',
              createdUserId: 'new-user',
              decidedAt: T0,
            }),
          ];
        }
        return undefined;
      };
    }

    /** Como `approveSetup`, pero conservando un `onQuery` previo que se evalúa primero. */
    function approveSetupWith(
      first: (sql: string, params: unknown[]) => unknown,
    ): void {
      approveSetup();
      const rest = onQuery;
      onQuery = (sql, params) => first(sql, params) ?? rest(sql, params);
    }

    beforeEach(() => approveSetup());

    it('crea la cuenta por el camino del administrador (rol Residente, familia de la solicitud, invitedBy) y marca la solicitud aprobada', async () => {
      const result = await service.approve(adminActor(), INVITATION_ID);

      expect(usersService.createAccountByAdminWithStatus).toHaveBeenCalledWith(
        {
          rut: '11.222.333-9',
          name: 'Pedro Pérez',
          email: 'pedro@correo.cl',
          phone: '+56911112222',
          age: 40,
          roleIds: ['role-residente'],
          familyId: FAMILY_ID,
        },
        adminActor(),
        {
          userId: HEAD.id,
          name: HEAD.name,
          condominiumName: 'San Lorenzo',
        },
        // El correo sale DESPUÉS del commit, no dentro de createAccount.
        { sendActivationEmail: false },
      );
      const update = queries.find((q) =>
        q.sql.includes('SET "status" = \'approved\''),
      );
      expect(update?.params).toEqual([INVITATION_ID, 'admin-1', 'new-user']);
      expect(update?.sql).toContain(`"status" = 'pending'`);
      expect(result).toMatchObject({
        invitation: {
          id: INVITATION_ID,
          status: 'approved',
          decidedBy: { id: 'admin-1', name: 'Admin' },
          createdUserId: 'new-user',
        },
        user: {
          id: 'new-user',
          name: 'Pedro Pérez',
          email: 'pedro@correo.cl',
          status: 'pending',
        },
        activationEmailSent: true,
      });
    });

    it('bloquea la FAMILIA con FOR NO KEY UPDATE NOWAIT (no FOR UPDATE, no espera) y lee la solicitud acotada al condominio, sin lock de fila', async () => {
      await service.approve(adminActor(), INVITATION_ID);

      const familyLock = queries.find((q) => q.sql.includes('FROM "families"'));
      expect(familyLock?.sql).toContain('FOR NO KEY UPDATE NOWAIT');
      expect(familyLock?.params).toEqual([FAMILY_ID, ORG_A]);
      const reads = queries.filter(
        (q) =>
          q.sql.startsWith('SELECT * FROM "household_invitations"') &&
          q.sql.includes('"organizationId" = $2'),
      );
      expect(reads.length).toBeGreaterThan(0);
      for (const read of reads) {
        expect(read.sql).not.toContain('FOR UPDATE');
        expect(read.params).toEqual([INVITATION_ID, ORG_A]);
      }
      // Ningún FOR UPDATE en todo el camino de aprobar.
      expect(queries.some((q) => /FOR UPDATE/.test(q.sql))).toBe(false);
    });

    it('el correo de activación sale DESPUÉS de confirmar y su resultado va en activationEmailSent', async () => {
      usersService.sendActivationEmail.mockResolvedValue(false);

      const result = await service.approve(adminActor(), INVITATION_ID);

      expect(usersService.sendActivationEmail).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'new-user', email: 'pedro@correo.cl' }),
        expect.objectContaining({ name: HEAD.name }),
      );
      expect(result.activationEmailSent).toBe(false);
      expect(result.organizationId).toBe(ORG_A);
    });

    it('deja constancia USERS/CREATE de la cuenta creada en la bitácora del condominio', async () => {
      await service.approve(adminActor(), INVITATION_ID);

      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'USERS',
          action: 'CREATE',
          userId: 'admin-1',
          organizationId: ORG_A,
          entityId: 'new-user',
          entityType: 'User',
        }),
      );
    });

    it('quien pidió ya no es el titular del hogar: 409 claro y no crea la cuenta', async () => {
      familyHead = 'otro-titular';

      const failure = await service
        .approve(adminActor(), INVITATION_ID)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).message).toBe(
        REQUESTER_NOT_HEAD_MESSAGE,
      );
      expect(
        usersService.createAccountByAdminWithStatus,
      ).not.toHaveBeenCalled();
    });

    it('hogar sin titular, o solicitante deshabilitado o fuera del hogar: 409 y no crea', async () => {
      familyHead = null;
      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toBeInstanceOf(ConflictException);

      familyHead = HEAD.id;
      headActive = false;
      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(
        usersService.createAccountByAdminWithStatus,
      ).not.toHaveBeenCalled();
    });

    it('hogar inexistente o inactivo: 409 y no crea', async () => {
      familyLocked = false;

      const failure = await service
        .approve(adminActor(), INVITATION_ID)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).message).toBe(
        HOUSEHOLD_UNAVAILABLE_MESSAGE,
      );
      expect(
        usersService.createAccountByAdminWithStatus,
      ).not.toHaveBeenCalled();
    });

    it('otra operación tiene el hogar (55P03 por NOWAIT o lock_timeout): 409 sin esperar', async () => {
      onQuery = (sql) => {
        if (sql.includes('NOWAIT')) {
          throw Object.assign(new Error('lock not available'), {
            code: '55P03',
          });
        }
        return undefined;
      };
      approveSetupWith(onQuery);

      const failure = await service
        .approve(adminActor(), INVITATION_ID)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).message).toBe(
        HOUSEHOLD_BUSY_MESSAGE,
      );
      expect(usersService.discardProvisionedAccount).not.toHaveBeenCalled();
    });

    it('si el UPDATE a approved no se confirma (un rechazo ganó), la cuenta recién creada se DESCARTA y no sale el correo', async () => {
      const base = onQuery;
      onQuery = (sql, params) =>
        sql.includes('SET "status" = \'approved\'') ? [] : base(sql, params);

      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(usersService.discardProvisionedAccount).toHaveBeenCalledWith(
        'new-user',
      );
      expect(usersService.sendActivationEmail).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it('si el commit falla tras crear la cuenta, se descarta y no sale el correo', async () => {
      const base = onQuery;
      onQuery = (sql, params) => {
        if (sql.includes('SET "status" = \'approved\'')) {
          throw new Error('commit failed');
        }
        return base(sql, params);
      };

      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toThrow('commit failed');

      expect(usersService.discardProvisionedAccount).toHaveBeenCalledWith(
        'new-user',
      );
      expect(usersService.sendActivationEmail).not.toHaveBeenCalled();
    });

    it('un fallo al crear la cuenta NO descarta nada (no hay cuenta)', async () => {
      usersService.createAccountByAdminWithStatus.mockRejectedValue(
        new Error('boom'),
      );

      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toThrow('boom');
      expect(usersService.discardProvisionedAccount).not.toHaveBeenCalled();
    });

    it('avisa al titular de que se aprobó', async () => {
      await service.approve(adminActor(), INVITATION_ID);

      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          eventKey: 'household-invitation.decided',
          recipients: { organizationId: ORG_A, userIds: [HEAD.id] },
          data: {
            invitationId: INVITATION_ID,
            familyId: FAMILY_ID,
            status: 'approved',
          },
        }),
      );
    });

    it('conflicto de RUT/correo/teléfono: 409 con el campo REAL, la solicitud NO se marca (sigue pendiente) y no se avisa', async () => {
      usersService.createAccountByAdminWithStatus.mockRejectedValue(
        new ConflictException({
          message: 'El RUT ya está en uso',
          field: 'rut',
        }),
      );

      const failure = await service
        .approve(adminActor(), INVITATION_ID)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        field: 'rut',
      });
      expect(
        queries.some((q) => q.sql.includes('SET "status" = \'approved\'')),
      ).toBe(false);
      expect(notify).not.toHaveBeenCalled();
    });

    it('un fallo cualquiera al crear la cuenta propaga el error (la transacción se revierte)', async () => {
      usersService.createAccountByAdminWithStatus.mockRejectedValue(
        new Error('boom'),
      );

      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toThrow('boom');
      expect(
        queries.some((q) => q.sql.includes('SET "status" = \'approved\'')),
      ).toBe(false);
    });

    it.each(['approved', 'rejected', 'cancelled', 'expired'])(
      'una solicitud %s: 409 y no crea cuenta',
      async (status) => {
        approveSetup(row({ status }));

        await expect(
          service.approve(adminActor(), INVITATION_ID),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(
          usersService.createAccountByAdminWithStatus,
        ).not.toHaveBeenCalled();
      },
    );

    it('solicitud de otro condominio (o inexistente): 404', async () => {
      onQuery = () => undefined;

      await expect(
        service.approve(adminActor({ organizationId: ORG_B }), INVITATION_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(
        usersService.createAccountByAdminWithStatus,
      ).not.toHaveBeenCalled();
    });

    it('el hogar se llenó entre tanto (alguien más ocupó el cupo): 400 y no crea', async () => {
      // 10 miembros vigentes + esta solicitud pendiente = 11 > tope 10.
      occupancy = { members: 10, pending: 1 };

      const failure = await service
        .approve(adminActor(), INVITATION_ID)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as BadRequestException).message).toBe(
        FAMILY_FULL_MESSAGE,
      );
      expect(
        usersService.createAccountByAdminWithStatus,
      ).not.toHaveBeenCalled();
    });

    it('el cupo justo (9 vigentes + esta pendiente = 10) se aprueba', async () => {
      occupancy = { members: 9, pending: 1 };

      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).resolves.toBeDefined();
    });

    it('datos ya depurados (titular o invitado anonimizados): 409 y no crea', async () => {
      approveSetup(row({ rut: null, name: null, email: null }));

      await expect(
        service.approve(adminActor(), INVITATION_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(
        usersService.createAccountByAdminWithStatus,
      ).not.toHaveBeenCalled();
    });

    it('el super-admin indica el condominio de la solicitud (el resto lo toma de su sesión)', async () => {
      const superAdmin = adminActor({
        organizationId: null,
        isSuperAdmin: true,
      });

      await service.approve(superAdmin, INVITATION_ID);

      const [dto] = usersService.createAccountByAdminWithStatus.mock
        .calls[0] as [Record<string, unknown>];
      expect(dto).toMatchObject({ organizationId: ORG_A });
      const read = queries.find((q) =>
        q.sql.startsWith('SELECT * FROM "household_invitations"'),
      );
      expect(read?.params).toEqual([INVITATION_ID]);
    });

    it('doble aprobación CONCURRENTE: una sola crea la cuenta, la otra recibe 409', async () => {
      // Doble con estado: la transacción serializa (como el FOR UPDATE) y el
      // estado de la solicitud cambia al aprobarla.
      let status = 'pending';
      let chain: Promise<unknown> = Promise.resolve();
      const statefulQuery = jest.fn((sql: string): Promise<unknown> => {
        if (
          sql.includes('FROM "household_invitations" WHERE "id" = $1') &&
          !sql.includes('FOR UPDATE')
        ) {
          return Promise.resolve([row({ status })]);
        }
        if (sql.includes('SET "status" = \'approved\'')) {
          status = 'approved';
          return Promise.resolve([row({ status: 'approved' })]);
        }
        if (sql.includes('FROM "families"')) {
          return Promise.resolve([{ headUserId: HEAD.id, active: true }]);
        }
        if (sql.startsWith('SELECT 1 AS "ok" FROM "user"')) {
          return Promise.resolve([{ ok: 1 }]);
        }
        if (sql.includes('AS "members"')) {
          return Promise.resolve([{ members: 2, pending: 1 }]);
        }
        if (sql.includes('"familyName"')) {
          return Promise.resolve([
            row({ status: 'approved', familyName: 'F' }),
          ]);
        }
        return Promise.resolve([]);
      });
      const dataSource = {
        query: statefulQuery,
        transaction: jest.fn((work: (manager: unknown) => Promise<unknown>) => {
          const run = chain.then(() => work({ query: statefulQuery }));
          chain = run.catch(() => undefined);
          return run;
        }),
      };
      const concurrent = new HouseholdInvitationsService(
        dataSource as unknown as DataSource,
        householdService as unknown as HouseholdService,
        usersService as unknown as UsersService,
        { notify } as unknown as NotificationsService,
        { log: auditLog } as unknown as AuditService,
        { householdRequestNotApproved } as unknown as MailService,
      );

      const results = await Promise.allSettled([
        concurrent.approve(adminActor(), INVITATION_ID),
        concurrent.approve(adminActor(), INVITATION_ID),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const rejected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      expect(rejected?.reason).toBeInstanceOf(ConflictException);
      expect(usersService.createAccountByAdminWithStatus).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe('reject (administración)', () => {
    function rejectSetup(): void {
      onQuery = (sql) =>
        sql.includes('SET "status" = \'rejected\'')
          ? [
              row({
                status: 'rejected',
                decidedById: 'admin-1',
                decidedAt: T0,
                rejectionReason: 'No corresponde',
              }),
            ]
          : undefined;
    }

    it('rechaza con motivo, acotado al condominio, y avisa al titular con el motivo', async () => {
      rejectSetup();

      const result = await service.reject(
        adminActor(),
        INVITATION_ID,
        '  No corresponde  ',
      );

      expect(result).toMatchObject({
        status: 'rejected',
        decidedById: 'admin-1',
        rejectionReason: 'No corresponde',
      });
      const update = queries.find((q) =>
        q.sql.includes('SET "status" = \'rejected\''),
      );
      expect(update?.params).toEqual([
        INVITATION_ID,
        'admin-1',
        'No corresponde',
        ORG_A,
      ]);
      expect(update?.sql).toContain(`"status" = 'pending'`);
      const [input] = notify.mock.calls[0] as [
        { message: string; data: unknown },
      ];
      // El motivo (texto libre) y el nombre del invitado NO viajan en la notificación.
      expect(input.message).not.toContain('No corresponde');
      expect(input.message).not.toContain('Pedro');
      expect(input.message).toContain('El motivo está en la solicitud');
      expect(input.data).toMatchObject({ status: 'rejected' });
    });

    it('avisa por correo a la persona invitada DESPUÉS de rechazar: solo la dirección, sin el nombre de nadie ni el motivo', async () => {
      rejectSetup();

      await service.reject(adminActor(), INVITATION_ID, 'No corresponde');

      expect(householdRequestNotApproved).toHaveBeenCalledTimes(1);
      expect(householdRequestNotApproved).toHaveBeenCalledWith({
        email: 'pedro@correo.cl',
      });
      const passed = JSON.stringify(householdRequestNotApproved.mock.calls);
      expect(passed).not.toContain('No corresponde');
      expect(passed).not.toContain('Pedro Pérez');
      expect(passed).not.toContain(HEAD.name);
    });

    it('no envía correo si el rechazo falla (404 o ya decidida)', async () => {
      await expect(
        service.reject(adminActor(), INVITATION_ID, undefined),
      ).rejects.toBeInstanceOf(NotFoundException);
      onQuery = (sql) =>
        sql.startsWith('SELECT 1 AS "ok" FROM "household_invitations"')
          ? [{ ok: 1 }]
          : undefined;
      await expect(
        service.reject(adminActor(), INVITATION_ID, undefined),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(householdRequestNotApproved).not.toHaveBeenCalled();
    });

    it('una solicitud depurada (sin correo) no envía nada', async () => {
      onQuery = (sql) =>
        sql.includes('SET "status" = \'rejected\'')
          ? [row({ status: 'rejected', email: null, name: null })]
          : undefined;

      await service.reject(adminActor(), INVITATION_ID, undefined);

      expect(householdRequestNotApproved).not.toHaveBeenCalled();
    });

    it('no depende de poder leer al titular: el rechazo se completa y el correo sale igual (no lleva su nombre)', async () => {
      onQuery = (sql) => {
        if (sql.includes('SET "status" = \'rejected\'')) {
          return [row({ status: 'rejected' })];
        }
        if (sql.includes('SELECT "name" FROM "user"')) {
          return [];
        }
        return undefined;
      };

      await expect(
        service.reject(adminActor(), INVITATION_ID, undefined),
      ).resolves.toMatchObject({ status: 'rejected' });

      expect(householdRequestNotApproved).toHaveBeenCalledWith({
        email: 'pedro@correo.cl',
      });
    });

    it('sin motivo guarda null', async () => {
      rejectSetup();

      await service.reject(adminActor(), INVITATION_ID, undefined);

      const update = queries.find((q) =>
        q.sql.includes('SET "status" = \'rejected\''),
      );
      expect(update?.params[2]).toBeNull();
    });

    it('otro condominio o inexistente: 404; ya decidida: 409', async () => {
      await expect(
        service.reject(adminActor(), INVITATION_ID, undefined),
      ).rejects.toBeInstanceOf(NotFoundException);

      onQuery = (sql) =>
        sql.startsWith('SELECT 1 AS "ok" FROM "household_invitations"')
          ? [{ ok: 1 }]
          : undefined;
      await expect(
        service.reject(adminActor(), INVITATION_ID, undefined),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('expireStale', () => {
    it('vence las pendientes con más de 30 días, avisa a cada titular y devuelve lo vencido', async () => {
      onQuery = (sql) =>
        sql.includes('SET "status" = \'expired\'')
          ? [row({ status: 'expired', decidedAt: T0 })]
          : undefined;

      const expired = await service.expireStale();

      const update = queries.find((q) =>
        q.sql.includes('SET "status" = \'expired\''),
      );
      expect(update?.params).toEqual([INVITATION_EXPIRATION_DAYS, 200]);
      expect(INVITATION_EXPIRATION_DAYS).toBe(30);
      expect(update?.sql).toContain(`"status" = 'pending'`);
      expect(update?.sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(expired).toEqual([
        {
          id: INVITATION_ID,
          organizationId: ORG_A,
          familyId: FAMILY_ID,
          requestedById: HEAD.id,
          name: 'Pedro Pérez',
        },
      ]);
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          eventKey: 'household-invitation.decided',
          data: expect.objectContaining({ status: 'expired' }) as unknown,
        }),
      );
    });

    it('sin solicitudes vencidas no avisa a nadie', async () => {
      await expect(service.expireStale()).resolves.toEqual([]);
      expect(notify).not.toHaveBeenCalled();
    });
  });
});
