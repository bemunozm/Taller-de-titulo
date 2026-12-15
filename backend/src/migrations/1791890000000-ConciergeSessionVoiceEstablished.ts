import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Virtual kiosk voice calls, hardening (docs/modulos/kiosco-virtual.md).
 *
 *  - `concierge_sessions.voiceEstablishedAt` (timestamptz NULL): when the
 *    voice of a virtual kiosk call was actually established (session created at
 *    the provider and its sideband attached). The per-condominium daily cap and
 *    the per-house cap count ONLY these rows: a request that failed before
 *    reaching that point must not use them up.
 *  - `concierge_sessions.targetFamilyCandidates` (jsonb NULL): for a call
 *    created with an ambiguous house number, the ids of the families that
 *    matched it. The call can later be pinned only to one of them.
 *
 * Every statement is re-runnable (`IF NOT EXISTS`).
 */
export class ConciergeSessionVoiceEstablished1791890000000
  implements MigrationInterface
{
  name = 'ConciergeSessionVoiceEstablished1791890000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "voiceEstablishedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "targetFamilyCandidates" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "targetFamilyCandidates"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "voiceEstablishedAt"`,
    );
  }
}
