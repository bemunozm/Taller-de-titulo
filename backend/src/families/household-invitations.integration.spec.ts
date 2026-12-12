import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../database/typeorm-options';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { AuditService } from '../audit/audit.service';
import type { MailService } from '../mail/mail.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { CreateAccountByAdminDto } from '../users/dto/create-account-by-admin.dto';
import type { UsersService } from '../users/users.service';
import { HouseholdInvitationsService } from './household-invitations.service';
import type { HouseholdService } from './household.service';

/**
 * Aprobación de solicitudes contra un Postgres REAL. Se salta sin
 * `INVITATIONS_IT_DB`: apunta a una BD TEMPORAL con las migraciones aplicadas
 * (`node scripts/gate-db.cjs create` + `npm run migration:run` con `DB_NAME`
 * de esa BD). Nunca a la de desarrollo.
 *
 * Qué cubre y por qué no se puede con mocks: `approve` toma locks sobre la
 * fila de la familia y, MIENTRAS los tiene, `UsersService` inserta al usuario
 * por OTRA conexión del pool (`familyId` es una FK a esa fila). Un
 * `FOR UPDATE` en la familia choca con el `FOR KEY SHARE` de esa FK: la
 * transacción espera a la inserción y la inserción a la transacción
 * (Postgres no lo ve como deadlock: uno de los dos esperantes está en JS).
 * `UsersService` se reemplaza por un doble que hace EXACTAMENTE eso: insertar
 * el usuario por una conexión distinta de la transacción.
 */
const databaseName = process.env.INVITATIONS_IT_DB;
const suite = databaseName ? describe : describe.skip;

interface FakeUsers {
  service: UsersService;
  emailsSent: string[];
  discarded: string[];
  failActivationEmail: boolean;
}

function buildFakeUsers(dataSource: DataSource): FakeUsers {
  const state: FakeUsers = {
    emailsSent: [],
    discarded: [],
    failActivationEmail: false,
    service: undefined as unknown as UsersService,
  };
  const fake = {
    findResidentRole: () => Promise.resolve({ id: randomUUID() }),
    findOrganizationName: () => Promise.resolve('Condominio de prueba'),
    // Inserta por el pool (otra conexión), como `userRepository.save`.
    createAccountByAdminWithStatus: async (dto: CreateAccountByAdminDto) => {
      const [user] = await dataSource.query<
        Array<{ id: string; name: string; email: string }>
      >(
        `INSERT INTO "user" ("name", "email", "rut", "familyId")
         VALUES ($1, $2, $3, $4) RETURNING "id", "name", "email"`,
        [dto.name, dto.email, dto.rut, dto.familyId],
      );
      return { user, activationEmailSent: false, householdHead: null };
    },
    discardProvisionedAccount: async (userId: string) => {
      state.discarded.push(userId);
      await dataSource.query(`DELETE FROM "user" WHERE "id" = $1`, [userId]);
    },
    sendActivationEmail: (user: { email: string }) => {
      if (state.failActivationEmail) {
        return Promise.resolve(false);
      }
      state.emailsSent.push(user.email);
      return Promise.resolve(true);
    },
  };
  state.service = fake as unknown as UsersService;
  return state;
}

suite('HouseholdInvitationsService (Postgres real)', () => {
  let dataSource: DataSource;
  let users: FakeUsers;
  let service: HouseholdInvitationsService;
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

  beforeEach(async () => {
    users = buildFakeUsers(dataSource);
    service = new HouseholdInvitationsService(
      dataSource,
      { maxMembers: () => 10 } as unknown as HouseholdService,
      users.service,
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
    [{ id: headId }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "user" ("name", "email") VALUES ('Titular', $1) RETURNING "id"`,
      [`head-${randomUUID()}@test.cl`],
    );
    [{ id: familyId }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "families" ("name", "organizationId", "headUserId")
       VALUES ('Hogar', $1, $2) RETURNING "id"`,
      [organizationId, headId],
    );
    await dataSource.query(
      `UPDATE "user" SET "familyId" = $2 WHERE "id" = $1`,
      [headId, familyId],
    );
    const [{ id: adminId }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "user" ("name", "email") VALUES ('Admin', $1) RETURNING "id"`,
      [`admin-${randomUUID()}@test.cl`],
    );
    admin = {
      userId: adminId,
      organizationId,
      isSuperAdmin: false,
      permissionNames: new Set(['users.create']),
    };
  });

  async function seedPending(email = `pedro-${randomUUID()}@test.cl`) {
    const [row] = await dataSource.query<Array<{ id: string; email: string }>>(
      `INSERT INTO "household_invitations"
         ("organizationId", "familyId", "requestedById", "rut", "name", "email")
       VALUES ($1, $2, $3, $4, 'Pedro Pérez', $5) RETURNING "id", "email"`,
      [organizationId, familyId, headId, rutUnico(), email],
    );
    return row;
  }

  async function statusOf(id: string): Promise<string> {
    const [row] = await dataSource.query<Array<{ status: string }>>(
      `SELECT "status" FROM "household_invitations" WHERE "id" = $1`,
      [id],
    );
    return row.status;
  }

  async function countUsersByEmail(email: string): Promise<number> {
    const [row] = await dataSource.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS "n" FROM "user" WHERE "email" = $1`,
      [email],
    );
    return row.n;
  }

  it('aprobar NO se bloquea a sí misma y crea la cuenta', async () => {
    const invitation = await seedPending();

    const result = await service.approve(admin, invitation.id);

    expect(result.invitation.status).toBe('approved');
    expect(result.user.email).toBe(invitation.email);
    expect(await countUsersByEmail(invitation.email)).toBe(1);
    expect(users.emailsSent).toEqual([invitation.email]);
  }, 20_000);

  it('dos aprobaciones simultáneas: una cuenta y un 409', async () => {
    const invitation = await seedPending();

    const outcomes = await Promise.allSettled([
      service.approve(admin, invitation.id),
      service.approve(admin, invitation.id),
    ]);

    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(await countUsersByEmail(invitation.email)).toBe(1);
    expect(users.emailsSent).toHaveLength(1);
    expect(await statusOf(invitation.id)).toBe('approved');
  }, 20_000);

  it('si la aprobación no se confirma, descarta la cuenta y no envía el correo', async () => {
    const invitation = await seedPending();
    // Falla forzada DESPUÉS de crear la cuenta: el UPDATE a `approved` explota.
    await dataSource.query(`
      CREATE OR REPLACE FUNCTION it_fail_approve() RETURNS trigger AS $$
      BEGIN
        IF NEW."status" = 'approved' THEN
          RAISE EXCEPTION 'fallo forzado de la prueba';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await dataSource.query(
      `CREATE TRIGGER it_fail_approve BEFORE UPDATE ON "household_invitations"
         FOR EACH ROW EXECUTE FUNCTION it_fail_approve()`,
    );
    try {
      await expect(service.approve(admin, invitation.id)).rejects.toThrow();
    } finally {
      await dataSource.query(
        `DROP TRIGGER IF EXISTS it_fail_approve ON "household_invitations"`,
      );
      await dataSource.query(`DROP FUNCTION IF EXISTS it_fail_approve()`);
    }

    expect(await countUsersByEmail(invitation.email)).toBe(0);
    expect(users.discarded).toHaveLength(1);
    expect(users.emailsSent).toEqual([]);
    expect(await statusOf(invitation.id)).toBe('pending');
  }, 20_000);

  it('si el correo falla tras confirmar, la aprobación vale y avisa activationEmailSent:false', async () => {
    const invitation = await seedPending();
    users.failActivationEmail = true;

    const result = await service.approve(admin, invitation.id);

    expect(result.activationEmailSent).toBe(false);
    expect(await statusOf(invitation.id)).toBe('approved');
    expect(await countUsersByEmail(invitation.email)).toBe(1);
  }, 20_000);
});

/** RUT sintético único (el valor no se valida en la BD; solo el índice de pendientes). */
function rutUnico(): string {
  return `9${Math.floor(Math.random() * 9_000_000 + 1_000_000)}-K`;
}
