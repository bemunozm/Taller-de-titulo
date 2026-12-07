import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Data fix: a "Pendiente" attempt without `expiresAt` never expired (the cron
 * skipped it) and, now that approving a pending pass opens the gate, would be
 * an eternal "open the gate" button. They are closed as "Expirado".
 *
 * Idempotent: it only touches rows that still match. `down` is intentionally a
 * no-op: re-opening expired attempts would be unsafe, and the original rows
 * are not distinguishable afterwards.
 */
export class ExpireUndatedPendingAttempts1791730000000
  implements MigrationInterface
{
  name = 'ExpireUndatedPendingAttempts1791730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "access_attempts" SET "decision" = 'Expirado' WHERE "decision" = 'Pendiente' AND "expiresAt" IS NULL`,
    );
  }

  public async down(): Promise<void> {
    // Intentionally empty (see the class docs).
  }
}
