import type { QueryRunner } from 'typeorm';
import { VehicleScopeSince1791710000000 } from '../1791710000000-VehicleScopeSince';

describe('VehicleScopeSince1791710000000', () => {
  const migration = new VehicleScopeSince1791710000000();

  it('agrega la columna, rellena con createdAt solo los NULL y la deja NOT NULL con DEFAULT now(), todo idempotente', async () => {
    const statements: string[] = [];
    const runner = {
      query: jest.fn((sql: string) => {
        statements.push(sql);
        return Promise.resolve([]);
      }),
    } as unknown as QueryRunner;

    await migration.up(runner);

    expect(statements).toHaveLength(4);
    expect(statements[0]).toContain('ADD COLUMN IF NOT EXISTS "scopeSince"');
    expect(statements[1]).toBe(
      'UPDATE "vehicles" SET "scopeSince" = "createdAt" WHERE "scopeSince" IS NULL',
    );
    expect(statements[2]).toContain('SET DEFAULT now()');
    expect(statements[3]).toContain('SET NOT NULL');
  });

  it('down elimina la columna si existe', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await migration.down({ query } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DROP COLUMN IF EXISTS "scopeSince"'),
    );
  });
});
