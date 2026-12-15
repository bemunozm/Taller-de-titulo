import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Voice calls from the virtual kiosk (docs/modulos/kiosco-virtual.md).
 *
 *  - `concierge_sessions.visitorId` (varchar(22) NULL): visitor session
 *    (phone) that owns the call. `NULL` for device sessions.
 *  - `concierge_sessions.targetFamilyId` (uuid NULL): house called through
 *    the virtual kiosk (no FK: it is a control reference).
 *  - Partial index `IDX_concierge_sessions_virtual_calls`
 *    (`organizationId`, `createdAt`) WHERE `source = 'virtual-kiosk'`: backs
 *    the per-condominium daily cap and the per-house cap.
 *
 * `source` is an unconstrained varchar(16), so the `virtual-kiosk` value needs
 * no schema change. Every statement is re-runnable (`IF NOT EXISTS`).
 */
export class ConciergeSessionVisitorCalls1791880000000
  implements MigrationInterface
{
  name = 'ConciergeSessionVisitorCalls1791880000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "visitorId" character varying(22)`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "targetFamilyId" uuid`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_concierge_sessions_virtual_calls" ON "concierge_sessions" ("organizationId", "createdAt") WHERE "source" = 'virtual-kiosk'`,
    );
  }

  /**
   * Drops the index and both columns. Rows with `source = 'virtual-kiosk'` are
   * kept (history): the previous code never creates them, and no device can
   * operate them (their `hubId` belongs to a virtual kiosk, which has no device
   * credential).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_concierge_sessions_virtual_calls"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "targetFamilyId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "visitorId"`,
    );
  }
}
