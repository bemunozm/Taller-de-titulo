import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Entrance cameras of a kiosk (docs/modulos/kiosco-voz-gpt-live.md §17,
 * "Cámaras de la entrada"): during a direct call the resident who answered may
 * watch, live, the cameras of the entrance where the visitor is.
 *
 *  - `hubs.entranceCameraIds` (uuid[] NOT NULL DEFAULT '{}'): ordered list of
 *    camera ids chosen by the condominium administrator for that kiosk
 *    (`web-kiosk` or `virtual-kiosk`). No FK (an array cannot carry one): the
 *    backend keeps only active cameras of the same condominium when reading.
 *
 * The default leaves every existing hub with an empty list (no video in the
 * call): nothing changes until the administrator configures it. Re-runnable
 * (`IF NOT EXISTS`) and reversible.
 */
export class HubEntranceCameras1791930000000 implements MigrationInterface {
  name = 'HubEntranceCameras1791930000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "hubs" ADD COLUMN IF NOT EXISTS "entranceCameraIds" uuid array NOT NULL DEFAULT '{}'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "hubs" DROP COLUMN IF EXISTS "entranceCameraIds"`,
    );
  }
}
