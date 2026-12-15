import type { QueryRunner } from 'typeorm';
import { AccessAttemptRequestedByCamera1791720000000 } from '../1791720000000-AccessAttemptRequestedByCamera';

describe('AccessAttemptRequestedByCamera1791720000000', () => {
  const migration = new AccessAttemptRequestedByCamera1791720000000();

  it('adds a nullable varchar(128) column, idempotently', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await migration.up({ query } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledTimes(1);
    const sql = (query.mock.calls[0] as [string])[0];
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "requestedByCameraId"');
    expect(sql).toContain('character varying(128)');
    expect(sql).not.toContain('NOT NULL');
  });

  it('down drops the column if it exists', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await migration.down({ query } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DROP COLUMN IF EXISTS "requestedByCameraId"'),
    );
  });
});
