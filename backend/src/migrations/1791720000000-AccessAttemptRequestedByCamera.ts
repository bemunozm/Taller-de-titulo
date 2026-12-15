import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `access_attempts.requestedByCameraId`: reference (camera id or mountPath, the
 * same value `plate_detections.cameraId` holds) of the camera whose reading
 * asked the concierge for approval. A pass started by a register-only camera
 * and promoted by an access camera keeps pointing to the first detection, so
 * without this column the pending approval looks like it came from the
 * register-only camera.
 *
 * Nullable and without backfill (old attempts stay null). Idempotent.
 */
export class AccessAttemptRequestedByCamera1791720000000
  implements MigrationInterface
{
  name = 'AccessAttemptRequestedByCamera1791720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "access_attempts" ADD COLUMN IF NOT EXISTS "requestedByCameraId" character varying(128)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "access_attempts" DROP COLUMN IF EXISTS "requestedByCameraId"`,
    );
  }
}
