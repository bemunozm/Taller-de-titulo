import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Vehicle crossings (with or without a plate read) and the gate-opening timing
 * (`contracts/vehicle-crossings.json`, `contracts/metrics-lpr.json`).
 *
 *  - `vehicle_crossings`: one row per vehicle that crosses a camera's direction
 *    line. `plate_detections` / `vehicle_passages` keep requiring a plate (not
 *    relaxed): vehicles whose plate was not read live only here. Indexes:
 *    `(organizationId, crossedAt)` for the list and the metrics, a UNIQUE ingest
 *    key (a worker retry never duplicates a crossing) and a partial UNIQUE on
 *    `passageId` (a passage is linked to at most ONE crossing).
 *  - `access_attempts`: the instants of the AUTOMATIC opening path (first seen,
 *    woke, first plate read, crossed, emitted, decided, ordered, confirmed) and a
 *    partial index for the gate-response metric.
 *
 * Additive and re-runnable (`IF NOT EXISTS`); `down` drops exactly what `up` adds.
 */
export class VehicleCrossingsAndGateTiming1792000000000
  implements MigrationInterface
{
  name = 'VehicleCrossingsAndGateTiming1792000000000';

  private static readonly ATTEMPT_COLUMNS = [
    'vehicleFirstSeenAt',
    'wokeAt',
    'firstPlateReadAt',
    'crossedAt',
    'emittedAt',
    'decidedAt',
    'openOrderedAt',
    'openConfirmedAt',
  ] as const;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "vehicle_crossings" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organizationId" uuid NOT NULL, "cameraId" uuid NOT NULL, "vehicleUid" integer NOT NULL, "direction" character varying(16) NOT NULL, "crossedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "firstSeenAt" TIMESTAMP WITH TIME ZONE NOT NULL, "wokeAt" TIMESTAMP WITH TIME ZONE, "plate" character varying(64), "passageId" uuid, "readBy" character varying(16) NOT NULL DEFAULT 'none', "counted" boolean NOT NULL DEFAULT false, "snapshotKey" character varying(512), "frameKey" character varying(512), "anonymizedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_bbdc1534435abfd989a75202114" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_vehicle_crossings_passage" ON "vehicle_crossings" ("passageId") WHERE "passageId" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_vehicle_crossings_ingest" ON "vehicle_crossings" ("organizationId", "cameraId", "vehicleUid", "crossedAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_vehicle_crossings_org_crossed_at" ON "vehicle_crossings" ("organizationId", "crossedAt")`,
    );
    for (const column of VehicleCrossingsAndGateTiming1792000000000.ATTEMPT_COLUMNS) {
      await queryRunner.query(
        `ALTER TABLE "access_attempts" ADD COLUMN IF NOT EXISTS "${column}" TIMESTAMP WITH TIME ZONE`,
      );
    }
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_access_attempts_org_open_confirmed" ON "access_attempts" ("organizationId", "openConfirmedAt") WHERE "openConfirmedAt" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "vehicle_crossings" ADD CONSTRAINT "FK_8fad9e720fa74f0c05b2c39f11e" FOREIGN KEY ("passageId") REFERENCES "vehicle_passages"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vehicle_crossings" DROP CONSTRAINT IF EXISTS "FK_8fad9e720fa74f0c05b2c39f11e"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_access_attempts_org_open_confirmed"`,
    );
    for (const column of [
      ...VehicleCrossingsAndGateTiming1792000000000.ATTEMPT_COLUMNS,
    ].reverse()) {
      await queryRunner.query(
        `ALTER TABLE "access_attempts" DROP COLUMN IF EXISTS "${column}"`,
      );
    }
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_vehicle_crossings_org_crossed_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_vehicle_crossings_ingest"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_vehicle_crossings_passage"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "vehicle_crossings"`);
  }
}
