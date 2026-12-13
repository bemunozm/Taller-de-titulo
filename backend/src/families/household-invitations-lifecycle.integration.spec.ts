import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service';
import type { MailService } from '../mail/mail.service';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../database/typeorm-options';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { NotificationsService } from '../notifications/notifications.service';
import { createErasureTransaction } from '../privacy/erasure.repository';
import { rutKey } from '../privacy/privacy-identifiers';
import { batchStatement, SET_BASED_SWEEPS } from '../privacy/retention-sql';
import type { UsersService } from '../users/users.service';
import { clearHeadOfUser, setFamilyHead } from './family-head';
import { purgeInvitationPersonalData } from './household-invitation-privacy';
import {
  HouseholdInvitationsService,
  REQUESTER_NOT_HEAD_MESSAGE,
} from './household-invitations.service';
import type { HouseholdService } from './household.service';

/**
 * Ciclo de vida de las solicitudes de invitación contra un Postgres REAL: la
 * cancelación automática (con su registro de auditoría), la autoridad del
 * solicitante al aprobar, la retención y la supresión a pedido. Se salta sin
 * `INVITATIONS_IT_DB` (BD TEMPORAL con las migraciones aplicadas; ver
 * `household-invitations.integration.spec.ts`).
 */
const databaseName = process.env.INVITATIONS_IT_DB;
const suite = databaseName ? describe : describe.skip;

const RUT = '11.222.333-9';

suite('Solicitudes de invitación: ciclo de vida (Postgres real)', () => {
  let dataSource: DataSource;
  let service: HouseholdInvitationsService;
  let usersCreated: number;
  let organizationId: string;
  let familyId: string;
  let headId: string;
  let admin: TenantActor;

  beforeAll(async () => {
    dataSource = new DataSource(
      buildTypeOrmOptions(
        readerFromEnv({ ...process.env, DB_NAME: databaseName }),
      ),
    );
    await dataSource.initialize();
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  async function insertUser(label: string): Promise<string> {
    const [{ id }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "user" ("name", "email") VALUES ($1, $2) RETURNING "id"`,
      [label, `${label}-${randomUUID()}@test.cl`],
    );
    return id;
  }

  beforeEach(async () => {
    usersCreated = 0;
    const fakeUsers = {
      findResidentRole: () => Promise.resolve({ id: randomUUID() }),
      findOrganizationName: () => Promise.resolve('Condominio de prueba'),
      createAccountByAdminWithStatus: async (dto: {
        name: string;
        email: string;
        rut: string;
        familyId: string;
      }) => {
        usersCreated++;
        const [user] = await dataSource.query<
          Array<{ id: string; name: string; email: string }>
        >(
          `INSERT INTO "user" ("name", "email", "rut", "familyId")
           VALUES ($1, $2, $3, $4) RETURNING "id", "name", "email"`,
          [dto.name, dto.email, dto.rut, dto.familyId],
        );
        return { user, activationEmailSent: false, householdHead: null };
      },
      discardProvisionedAccount: jest.fn(),
      sendActivationEmail: () => Promise.resolve(true),
    };
    service = new HouseholdInvitationsService(
      dataSource,
      { maxMembers: () => 10 } as unknown as HouseholdService,
      fakeUsers as unknown as UsersService,
      { notify: jest.fn() } as unknown as NotificationsService,
      { log: jest.fn() } as unknown as AuditService,
      { householdRequestNotApproved: jest.fn() } as unknown as MailService,
    );
    organizationId = randomUUID();
    await dataSource.query(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES ($1, 'Condominio de prueba', $2, now())`,
      [organizationId, `org-${organizationId}`],
    );
    headId = await insertUser('titular');
    [{ id: familyId }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "families" ("name", "organizationId", "headUserId")
       VALUES ('Hogar', $1, $2) RETURNING "id"`,
      [organizationId, headId],
    );
    await dataSource.query(
      `UPDATE "user" SET "familyId" = $2 WHERE "id" = $1`,
      [headId, familyId],
    );
    admin = {
      userId: await insertUser('admin'),
      organizationId,
      isSuperAdmin: false,
      permissionNames: new Set(['users.create']),
    };
  });

  let rutCounter = 0;
  async function seed(
    overrides: {
      status?: string;
      rut?: string;
      decidedDaysAgo?: number;
      requestedById?: string | null;
      familyId?: string;
    } = {},
  ): Promise<string> {
    rutCounter++;
    const [{ id }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "household_invitations"
         ("organizationId", "familyId", "requestedById", "rut", "name", "email",
          "phone", "age", "status", "decidedAt", "rejectionReason")
       VALUES ($1, $2, $3, $4, 'Pedro Pérez', $5, '+56911112222', 40, $6,
               CASE WHEN $7::int IS NULL THEN NULL ELSE now() - make_interval(days => $7::int) END,
               'No corresponde')
       RETURNING "id"`,
      [
        organizationId,
        overrides.familyId ?? familyId,
        overrides.requestedById === undefined
          ? headId
          : overrides.requestedById,
        overrides.rut ?? `9.${String(100 + rutCounter)}.000-K`,
        `pedro-${randomUUID()}@test.cl`,
        overrides.status ?? 'pending',
        overrides.decidedDaysAgo ?? null,
      ],
    );
    return id;
  }

  type Row = {
    status: string;
    rut: string | null;
    name: string | null;
    email: string | null;
    phone: string | null;
    age: number | null;
    rejectionReason: string | null;
  };
  async function rowOf(id: string): Promise<Row> {
    const [row] = await dataSource.query<Row[]>(
      `SELECT "status", "rut", "name", "email", "phone", "age", "rejectionReason"
         FROM "household_invitations" WHERE "id" = $1`,
      [id],
    );
    return row;
  }

  async function cancellationAudits(invitationId: string) {
    return await dataSource.query<
      Array<{
        module: string;
        action: string;
        userId: string | null;
        organizationId: string;
        entityType: string;
        newValue: Record<string, unknown>;
      }>
    >(
      `SELECT "module", "action", "userId", "organizationId", "entityType", "newValue"
         FROM "audit_logs" WHERE "entityId" = $1 AND "action" = 'INVITATION_CANCEL'`,
      [invitationId],
    );
  }

  describe('cancelación automática (con auditoría de sistema)', () => {
    it('cambiar de titular cancela las pendientes del hogar y deja su registro sin actor ni datos del invitado', async () => {
      const pending = await seed();
      const approved = await seed({ status: 'approved', decidedDaysAgo: 1 });
      const newHead = await insertUser('nuevo');

      await dataSource.transaction((manager) =>
        setFamilyHead(manager, familyId, newHead),
      );

      expect((await rowOf(pending)).status).toBe('cancelled');
      expect((await rowOf(approved)).status).toBe('approved');
      const [audit] = await cancellationAudits(pending);
      expect(audit).toMatchObject({
        module: 'FAMILIES',
        action: 'INVITATION_CANCEL',
        userId: null,
        organizationId,
        entityType: 'HouseholdInvitation',
      });
      expect(audit.newValue).toMatchObject({
        reason: 'head-changed',
        status: 'cancelled',
        requestedById: headId,
      });
      for (const personal of ['rut', 'name', 'email', 'phone', 'age']) {
        expect(audit.newValue).not.toHaveProperty(personal);
      }
      expect(await cancellationAudits(approved)).toHaveLength(0);
    });

    it('dejar al MISMO titular no cancela nada', async () => {
      const pending = await seed();

      await dataSource.transaction((manager) =>
        setFamilyHead(manager, familyId, headId),
      );

      expect((await rowOf(pending)).status).toBe('pending');
    });

    it('el titular deja de serlo (sale, se deshabilita o se anonimiza): clearHeadOfUser cancela las pendientes de su hogar', async () => {
      const pending = await seed();

      await dataSource.transaction((manager) =>
        clearHeadOfUser(manager, headId),
      );

      expect((await rowOf(pending)).status).toBe('cancelled');
      const [audit] = await cancellationAudits(pending);
      expect(audit.newValue).toMatchObject({ reason: 'head-changed' });
    });

    it('si la transacción del cambio se revierte, la solicitud sigue pendiente y no queda registro', async () => {
      const pending = await seed();

      await expect(
        dataSource.transaction(async (manager) => {
          await clearHeadOfUser(manager, headId);
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');

      expect((await rowOf(pending)).status).toBe('pending');
      expect(await cancellationAudits(pending)).toHaveLength(0);
    });

    it('purgar datos por privacidad cancela la pendiente, la depura y deja su registro', async () => {
      const pending = await seed();
      const rejected = await seed({ status: 'rejected', decidedDaysAgo: 3 });

      await dataSource.transaction((manager) =>
        purgeInvitationPersonalData(manager, headId),
      );

      for (const id of [pending, rejected]) {
        expect(await rowOf(id)).toMatchObject({
          rut: null,
          name: null,
          email: null,
          phone: null,
          age: null,
          rejectionReason: null,
        });
      }
      expect((await rowOf(pending)).status).toBe('cancelled');
      expect((await rowOf(rejected)).status).toBe('rejected');
      const [audit] = await cancellationAudits(pending);
      expect(audit.newValue).toMatchObject({ reason: 'privacy-purge' });
      // La fila se conserva.
      const [{ n }] = await dataSource.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS "n" FROM "household_invitations" WHERE "id" = ANY($1::uuid[])`,
        [[pending, rejected]],
      );
      expect(n).toBe(2);
    });
  });

  describe('aprobar exige que quien pidió siga siendo el titular', () => {
    it('otro titular tomó el hogar (sin pasar por el cancelado automático, p. ej. datos antiguos): 409 claro y sin cuenta', async () => {
      const pending = await seed();
      const newHead = await insertUser('nuevo');
      await dataSource.query(
        `UPDATE "families" SET "headUserId" = $2 WHERE "id" = $1`,
        [familyId, newHead],
      );

      const failure = await service
        .approve(admin, pending)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).message).toBe(
        REQUESTER_NOT_HEAD_MESSAGE,
      );
      expect(usersCreated).toBe(0);
      expect((await rowOf(pending)).status).toBe('pending');
    });

    it('el titular fue deshabilitado: 409 y sin cuenta', async () => {
      const pending = await seed();
      await dataSource.query(
        `UPDATE "user" SET "deletedAt" = now() WHERE "id" = $1`,
        [headId],
      );

      await expect(service.approve(admin, pending)).rejects.toThrow(
        REQUESTER_NOT_HEAD_MESSAGE,
      );
      expect(usersCreated).toBe(0);
    });

    it('el hogar está inactivo o eliminado: 409 y sin cuenta', async () => {
      const pending = await seed();
      await dataSource.query(
        `UPDATE "families" SET "active" = false WHERE "id" = $1`,
        [familyId],
      );
      await expect(service.approve(admin, pending)).rejects.toBeInstanceOf(
        ConflictException,
      );

      await dataSource.query(
        `UPDATE "families" SET "active" = true, "deletedAt" = now() WHERE "id" = $1`,
        [familyId],
      );
      await expect(service.approve(admin, pending)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(usersCreated).toBe(0);
    });

    it('una solicitud cancelada por cambio de titular NO revive al restaurar la familia', async () => {
      const pending = await seed();
      const newHead = await insertUser('nuevo');
      await dataSource.transaction((manager) =>
        setFamilyHead(manager, familyId, newHead),
      );
      await dataSource.query(
        `UPDATE "families" SET "deletedAt" = now() WHERE "id" = $1`,
        [familyId],
      );
      await dataSource.query(
        `UPDATE "families" SET "deletedAt" = NULL WHERE "id" = $1`,
        [familyId],
      );

      await expect(service.approve(admin, pending)).rejects.toThrow(
        'ya no está pendiente',
      );
      expect(usersCreated).toBe(0);
    });
  });

  describe('retención (SQL real de los barridos)', () => {
    const sweepOf = (category: string) => {
      const sweep = SET_BASED_SWEEPS.find((s) => s.category === category);
      if (!sweep) throw new Error(`sin barrido ${category}`);
      return sweep;
    };
    const run = async (category: string, days: number) => {
      const { sql, params } = batchStatement(sweepOf(category), days, 500);
      const [row] = await dataSource.query<
        Array<{
          affected: number;
        }>
      >(sql, [...params]);
      return row.affected;
    };

    it('cerradas con más de 90 días y aprobadas con más de 30: datos a NULL; lo reciente y lo pendiente intactos; la fila se conserva', async () => {
      const oldRejected = await seed({
        status: 'rejected',
        decidedDaysAgo: 91,
      });
      const oldCancelled = await seed({
        status: 'cancelled',
        decidedDaysAgo: 120,
      });
      const oldExpired = await seed({ status: 'expired', decidedDaysAgo: 100 });
      const youngRejected = await seed({
        status: 'rejected',
        decidedDaysAgo: 89,
      });
      const oldApproved = await seed({
        status: 'approved',
        decidedDaysAgo: 31,
      });
      const youngApproved = await seed({
        status: 'approved',
        decidedDaysAgo: 29,
      });
      // Ni la antigüedad ni el estado: una pendiente nunca se depura por plazo.
      const oldPending = await seed({ status: 'pending' });
      await dataSource.query(
        `UPDATE "household_invitations" SET "createdAt" = now() - interval '400 days', "updatedAt" = now() - interval '400 days' WHERE "id" = $1`,
        [oldPending],
      );

      const closed = await run('householdInvitationsClosed', 90);
      const approvedCount = await run('householdInvitationsApproved', 30);

      // (el resto de la BD de la prueba puede tener filas propias: se compara por ids)
      expect(closed).toBeGreaterThanOrEqual(3);
      expect(approvedCount).toBeGreaterThanOrEqual(1);
      const purged = {
        rut: null,
        name: null,
        email: null,
        phone: null,
        age: null,
        rejectionReason: null,
      };
      for (const id of [oldRejected, oldCancelled, oldExpired, oldApproved]) {
        expect(await rowOf(id)).toMatchObject(purged);
      }
      expect((await rowOf(oldRejected)).status).toBe('rejected');
      expect((await rowOf(oldApproved)).status).toBe('approved');
      for (const id of [youngRejected, youngApproved, oldPending]) {
        const row = await rowOf(id);
        expect(row.rut).not.toBeNull();
        expect(row.name).toBe('Pedro Pérez');
      }
    });

    it('es idempotente: una segunda corrida no vuelve a tocar lo ya depurado', async () => {
      await seed({ status: 'rejected', decidedDaysAgo: 200 });
      await run('householdInvitationsClosed', 90);

      await expect(run('householdInvitationsClosed', 90)).resolves.toBe(0);
    });
  });

  describe('supresión a pedido por RUT (POST /privacy/erasure)', () => {
    it('depura las solicitudes del condominio con ese RUT (normalizado como el índice), cancela las pendientes con su auditoría y no toca otras personas ni otros condominios', async () => {
      const pendingSameRut = await seed({ rut: RUT });
      const rejectedSameRut = await seed({
        rut: '11222333-9',
        status: 'rejected',
        decidedDaysAgo: 2,
      });
      const otherPerson = await seed({ rut: '12.345.678-5' });
      // Mismo RUT en OTRO condominio: fuera del alcance.
      const otherOrg = randomUUID();
      await dataSource.query(
        `INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Otro', $2, now())`,
        [otherOrg, `org-${otherOrg}`],
      );
      const [{ id: otherFamily }] = await dataSource.query<
        Array<{ id: string }>
      >(
        `INSERT INTO "families" ("name", "organizationId") VALUES ('Otro hogar', $1) RETURNING "id"`,
        [otherOrg],
      );
      const [{ id: elsewhere }] = await dataSource.query<Array<{ id: string }>>(
        `INSERT INTO "household_invitations" ("organizationId", "familyId", "rut", "name", "email")
         VALUES ($1, $2, $3, 'Otro', $4) RETURNING "id"`,
        [otherOrg, otherFamily, RUT, `x-${randomUUID()}@test.cl`],
      );

      const purged = await dataSource.transaction((manager) =>
        createErasureTransaction((sql, params) =>
          manager.query(sql, params),
        ).purgeHouseholdInvitations({
          kind: 'rut',
          key: rutKey(RUT),
          organizationId,
        }),
      );

      expect(purged).toBe(2);
      expect(await rowOf(pendingSameRut)).toMatchObject({
        status: 'cancelled',
        rut: null,
        name: null,
        email: null,
        phone: null,
        age: null,
        rejectionReason: null,
      });
      expect(await rowOf(rejectedSameRut)).toMatchObject({
        status: 'rejected',
        rut: null,
        name: null,
      });
      expect((await rowOf(otherPerson)).rut).not.toBeNull();
      expect((await rowOf(elsewhere)).rut).not.toBeNull();
      const [audit] = await cancellationAudits(pendingSameRut);
      expect(audit.newValue).toMatchObject({ reason: 'privacy-purge' });
      expect(await cancellationAudits(rejectedSameRut)).toHaveLength(0);
    });
  });
});
