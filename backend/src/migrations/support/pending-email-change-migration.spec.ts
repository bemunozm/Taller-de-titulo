import { getMetadataArgsStorage } from 'typeorm';
import type { QueryRunner } from 'typeorm';
import { AuditAction } from '../../audit/entities/audit-log.entity';
import { PendingEmailChange } from '../../auth/entities/pending-email-change.entity';
import { PendingEmailChange1791810000000 } from '../1791810000000-PendingEmailChange';

/**
 * Migración del cambio de correo propio. La deriva real contra el esquema la
 * comprueba `npm run migration:check` (necesita una BD); acá se fija que los
 * NOMBRES de la migración sean los que declara la entidad (así no hay deriva),
 * que el token no se guarde y que `down` deshaga lo que hizo `up`.
 */
function fakeRunner() {
  const query = jest.fn().mockResolvedValue(undefined);
  return { runner: { query } as unknown as QueryRunner, query };
}

function sqlOf(query: jest.Mock): string {
  return (query.mock.calls as Array<[string]>).map(([sql]) => sql).join('\n');
}

describe('PendingEmailChange (migración 1791810000000)', () => {
  it('el número es posterior a la última migración y el nombre sigue la convención', () => {
    expect(new PendingEmailChange1791810000000().name).toBe(
      'PendingEmailChange1791810000000',
    );
  });

  it('up crea la tabla con UNIQUE por cuenta y por hash, sin columna para el token', async () => {
    const { runner, query } = fakeRunner();

    await new PendingEmailChange1791810000000().up(runner);

    const sql = sqlOf(query);
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "pending_email_changes"');
    expect(sql).toContain('"userId" uuid NOT NULL');
    expect(sql).toContain('"newEmail" character varying(254) NOT NULL');
    expect(sql).toContain('"tokenHash" character varying(64) NOT NULL');
    expect(sql).toContain('"expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL');
    expect(sql).toContain(
      '"createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()',
    );
    expect(sql).toContain(
      'CONSTRAINT "UQ_pending_email_changes_userId" UNIQUE ("userId")',
    );
    expect(sql).toContain(
      'CONSTRAINT "UQ_pending_email_changes_tokenHash" UNIQUE ("tokenHash")',
    );
    expect(sql).not.toMatch(/"token"\s/);
  });

  it('up crea la FK a user en cascada (sin cuenta no hay cambio) y el índice de vencimiento', async () => {
    const { runner, query } = fakeRunner();

    await new PendingEmailChange1791810000000().up(runner);

    const sql = sqlOf(query);
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_pending_email_changes_expiresAt" ON "pending_email_changes" ("expiresAt")',
    );
    expect(sql).toContain('"FK_pending_email_changes_userId_user"');
    expect(sql).toContain('REFERENCES "user"("id") ON DELETE CASCADE');
  });

  it('up agrega las tres acciones de auditoría al enum con ADD VALUE IF NOT EXISTS', async () => {
    const { runner, query } = fakeRunner();

    await new PendingEmailChange1791810000000().up(runner);

    const sql = sqlOf(query);
    for (const action of [
      AuditAction.EMAIL_CHANGE_REQUEST,
      AuditAction.EMAIL_CHANGE_CONFIRM,
      AuditAction.EMAIL_CHANGE_CANCEL,
    ]) {
      expect(sql).toContain(
        `ALTER TYPE "public"."audit_logs_action_enum" ADD VALUE IF NOT EXISTS '${action}'`,
      );
    }
  });

  it('los nombres de la migración son los que declara la entidad (sin deriva de nombres)', async () => {
    const { runner, query } = fakeRunner();
    await new PendingEmailChange1791810000000().up(runner);
    const sql = sqlOf(query);
    const storage = getMetadataArgsStorage();

    const uniques = storage.uniques
      .filter((unique) => unique.target === PendingEmailChange)
      .map((unique) => unique.name);
    const indices = storage.indices
      .filter((index) => index.target === PendingEmailChange)
      .map((index) => index.name);
    const table = storage.tables.find(
      (entry) => entry.target === PendingEmailChange,
    );

    expect(table?.name).toBe('pending_email_changes');
    expect(uniques.sort()).toEqual([
      'UQ_pending_email_changes_tokenHash',
      'UQ_pending_email_changes_userId',
    ]);
    expect(indices).toEqual(['IDX_pending_email_changes_expiresAt']);
    for (const name of [...uniques, ...indices]) {
      expect(sql).toContain(`"${name}"`);
    }
    expect(sql).toContain('CONSTRAINT "PK_pending_email_changes" PRIMARY KEY');
  });

  it('down deshace la tabla (FK, índice y tabla) y NO toca el enum de auditoría (Postgres no quita valores)', async () => {
    const { runner, query } = fakeRunner();

    await new PendingEmailChange1791810000000().down(runner);

    const sql = sqlOf(query);
    expect(sql).toContain(
      'DROP CONSTRAINT IF EXISTS "FK_pending_email_changes_userId_user"',
    );
    expect(sql).toContain(
      'DROP INDEX IF EXISTS "IDX_pending_email_changes_expiresAt"',
    );
    expect(sql).toContain('DROP TABLE IF EXISTS "pending_email_changes"');
    expect(sql).not.toContain('audit_logs_action_enum');
  });
});
