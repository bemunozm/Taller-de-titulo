import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `vehicles.scopeSince`: start of the history a family-scoped viewer may see
 * for a vehicle (gate passages and detections). Before this column the anchor
 * was `createdAt`, so when the owner (or the plate) changed, the new family
 * saw everything that happened before the vehicle became theirs.
 *
 *  - Adds the column nullable, backfills it with `createdAt` (nothing existing
 *    becomes more visible than it already was), then sets `DEFAULT now()` and
 *    `NOT NULL`.
 *  - Idempotent: `IF NOT EXISTS`, a backfill that only touches NULLs, and
 *    `SET DEFAULT`/`SET NOT NULL`, which are no-ops when already applied.
 */
export class VehicleScopeSince1791710000000 implements MigrationInterface {
  name = 'VehicleScopeSince1791710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "scopeSince" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `UPDATE "vehicles" SET "scopeSince" = "createdAt" WHERE "scopeSince" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "vehicles" ALTER COLUMN "scopeSince" SET DEFAULT now()`,
    );
    await queryRunner.query(
      `ALTER TABLE "vehicles" ALTER COLUMN "scopeSince" SET NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vehicles" DROP COLUMN IF EXISTS "scopeSince"`,
    );
  }
}
