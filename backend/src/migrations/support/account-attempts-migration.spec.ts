import { getMetadataArgsStorage } from 'typeorm';
import type { QueryRunner } from 'typeorm';
import { AccountAttempt } from '../../auth/entities/account-attempt.entity';
import { AccountAttempts1791830000000 } from '../1791830000000-AccountAttempts';

/**
 * Migración de los contadores de intentos por cuenta. La deriva real contra el
 * esquema la comprueba `npm run migration:check` (necesita una BD); acá se fija
 * que los NOMBRES coincidan con los de la entidad y que `down` deshaga `up`.
 */
function fakeRunner() {
  const query = jest.fn().mockResolvedValue(undefined);
  return { runner: { query } as unknown as QueryRunner, query };
}

function sqlOf(query: jest.Mock): string {
  return (query.mock.calls as Array<[string]>).map(([sql]) => sql).join('\n');
}

describe('AccountAttempts (migración 1791830000000)', () => {
  it('el número es posterior a la migración de la otra rama (1791820000000) y el nombre sigue la convención', () => {
    expect(new AccountAttempts1791830000000().name).toBe(
      'AccountAttempts1791830000000',
    );
  });

  it('up crea la tabla sin datos personales, el índice de consulta y la FK en cascada', async () => {
    const { runner, query } = fakeRunner();

    await new AccountAttempts1791830000000().up(runner);

    const sql = sqlOf(query);
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "account_attempts"');
    expect(sql).toContain('"userId" uuid NOT NULL');
    expect(sql).toContain('"kind" character varying(40) NOT NULL');
    expect(sql).toContain(
      '"createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()',
    );
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS "IDX_account_attempts_userId_kind_createdAt" ON "account_attempts" ("userId", "kind", "createdAt")',
    );
    expect(sql).toContain('"FK_account_attempts_userId_user"');
    expect(sql).toContain('REFERENCES "user"("id") ON DELETE CASCADE');
    expect(sql).not.toMatch(/email|password|token/i);
  });

  it('los nombres coinciden con los que declara la entidad (sin deriva de nombres)', async () => {
    const { runner, query } = fakeRunner();
    await new AccountAttempts1791830000000().up(runner);
    const sql = sqlOf(query);
    const storage = getMetadataArgsStorage();

    const indices = storage.indices
      .filter((index) => index.target === AccountAttempt)
      .map((index) => index.name);
    const table = storage.tables.find(
      (entry) => entry.target === AccountAttempt,
    );

    expect(table?.name).toBe('account_attempts');
    expect(indices).toEqual(['IDX_account_attempts_userId_kind_createdAt']);
    expect(sql).toContain('CONSTRAINT "PK_account_attempts" PRIMARY KEY');
  });

  it('down deshace la FK, el índice y la tabla', async () => {
    const { runner, query } = fakeRunner();

    await new AccountAttempts1791830000000().down(runner);

    const sql = sqlOf(query);
    expect(sql).toContain(
      'DROP CONSTRAINT IF EXISTS "FK_account_attempts_userId_user"',
    );
    expect(sql).toContain(
      'DROP INDEX IF EXISTS "IDX_account_attempts_userId_kind_createdAt"',
    );
    expect(sql).toContain('DROP TABLE IF EXISTS "account_attempts"');
  });
});
