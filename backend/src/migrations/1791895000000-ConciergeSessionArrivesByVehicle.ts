import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which access opens when a resident approves a concierge visit
 * (docs/modulos/kiosco-virtual.md, "Qué se abre al aprobar").
 *
 *  - `concierge_sessions.arrivesByVehicle` (boolean NULL): what the visitor
 *    answered to "¿Vienes en vehículo?". `true` also when the plate they gave
 *    was rejected by format (they still said they came by vehicle); `null`
 *    when it was never asked or answered. The request created from the session
 *    is vehicular (gate) if this is `true` or a valid plate was saved, and
 *    pedestrian (door) otherwise.
 *
 * Not personal data (a yes/no), so retention does not clear it. Re-runnable
 * (`IF NOT EXISTS`).
 */
export class ConciergeSessionArrivesByVehicle1791895000000
  implements MigrationInterface
{
  name = 'ConciergeSessionArrivesByVehicle1791895000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" ADD COLUMN IF NOT EXISTS "arrivesByVehicle" boolean`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "concierge_sessions" DROP COLUMN IF EXISTS "arrivesByVehicle"`,
    );
  }
}
