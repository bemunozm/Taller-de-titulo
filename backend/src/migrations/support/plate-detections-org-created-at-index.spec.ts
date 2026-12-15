import type { QueryRunner } from 'typeorm';
import { PlateDetectionsOrgCreatedAtIndex1791752000000 } from '../1791752000000-PlateDetectionsOrgCreatedAtIndex';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../../database/typeorm-options';

describe('PlateDetectionsOrgCreatedAtIndex1791752000000', () => {
  const migration = new PlateDetectionsOrgCreatedAtIndex1791752000000();

  it('creates the (organizationId, createdAt) index, idempotently', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await migration.up({ query } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledTimes(1);
    const sql = (query.mock.calls[0] as [string])[0];
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS');
    expect(sql).toContain('"IDX_plate_detections_org_created_at"');
    expect(sql).toContain('("organizationId", "createdAt")');
  });

  it('runs inside the shared transaction: it must NOT declare `transaction` (no CONCURRENTLY)', () => {
    // Con `migrationsTransactionMode: 'all'` (el modo por defecto, el que usa el
    // despliegue) TypeORM rechaza cualquier migración pendiente que declare
    // `transaction`, aunque sea `false` (ForbiddenTransactionModeOverrideError).
    expect('transaction' in migration).toBe(false);
    expect(migration.up.toString()).not.toContain('CONCURRENTLY');
  });

  it('the project keeps the default transaction mode ("all"), which is what makes the above true', () => {
    const options = buildTypeOrmOptions(readerFromEnv({}));

    expect(options).not.toHaveProperty('migrationsTransactionMode');
  });

  it('down drops the index if it exists', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await migration.down({ query } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'DROP INDEX IF EXISTS "public"."IDX_plate_detections_org_created_at"',
      ),
    );
  });
});
