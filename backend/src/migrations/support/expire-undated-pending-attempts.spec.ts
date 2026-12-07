import type { QueryRunner } from 'typeorm';
import { ExpireUndatedPendingAttempts1791730000000 } from '../1791730000000-ExpireUndatedPendingAttempts';

describe('ExpireUndatedPendingAttempts1791730000000', () => {
  const migration = new ExpireUndatedPendingAttempts1791730000000();

  it('expires only Pendiente attempts without expiresAt, in a single idempotent UPDATE', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await migration.up({ query } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      `UPDATE "access_attempts" SET "decision" = 'Expirado' WHERE "decision" = 'Pendiente' AND "expiresAt" IS NULL`,
    );
  });

  it('down does nothing', async () => {
    await expect(migration.down()).resolves.toBeUndefined();
  });
});
