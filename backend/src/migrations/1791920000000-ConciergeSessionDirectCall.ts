import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Direct visitor-resident call (docs/modulos/kiosco-voz-gpt-live.md,
 * "Llamada directa con el residente"). Minimal traceability only: the live
 * state of the call lives in memory and nothing is recorded.
 *
 *  - `concierge_sessions.directCallStartedAt` (timestamptz NULL): when a
 *    resident took the direct call. The conditional UPDATE on `IS NULL` is the
 *    claim (one direct call per session, the first resident wins).
 *  - `concierge_sessions.directCallEndedAt` (timestamptz NULL): when it ended.
 *  - `concierge_sessions.directCallAnsweredByUserId` (uuid NULL, no FK): the
 *    resident who took it.
 *  - `concierge_sessions.visitorWantsToTalk` (boolean NOT NULL DEFAULT false):
 *    the visitor asked Sofía to talk with the resident.
 *
 * Nullable columns and a safe default: existing rows and calls in progress at
 * deploy time are unaffected. Re-runnable (`IF NOT EXISTS`) and reversible.
 */
export class ConciergeSessionDirectCall1791920000000
  implements MigrationInterface
{
  name = 'ConciergeSessionDirectCall1791920000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "directCallStartedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "directCallEndedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "directCallAnsweredByUserId" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "visitorWantsToTalk" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "visitorWantsToTalk"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "directCallAnsweredByUserId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "directCallEndedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "directCallStartedAt"`,
    );
  }
}
