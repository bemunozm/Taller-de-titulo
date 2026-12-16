import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Resident requests per concierge call (docs/modulos/kiosco-voz-gpt-live.md,
 * "Insistencia tras un rechazo").
 *
 *  - `concierge_sessions.residentRequestCount` (integer NOT NULL DEFAULT 0):
 *    how many requests were sent to the resident in this call. At most 2: the
 *    original one and ONE extra (a resend after "no response" or an insistence
 *    after a rejection). Reserved with a compare-and-set UPDATE by the server.
 *
 *  - `concierge_sessions.residentRequestInsisted` (boolean NOT NULL DEFAULT
 *    false): the current request is the insistence after a rejection (shown
 *    to the resident as "La visita insiste" with the visitor's message). A
 *    reminder of the same request does not set it.
 *
 * Safe default for existing rows (0 = nothing reserved yet; a call already in
 * progress at deploy time keeps working: its first request was created before
 * the column existed, so it may get one extra request at most). Not personal
 * data. Re-runnable (`IF NOT EXISTS`).
 */
export class ConciergeSessionResidentRequestCount1791910000000
  implements MigrationInterface
{
  name = 'ConciergeSessionResidentRequestCount1791910000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "residentRequestCount" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "residentRequestInsisted" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "residentRequestInsisted"`,
    );
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "residentRequestCount"`,
    );
  }
}
