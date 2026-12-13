import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Revisión "a ciegas" de la identificación facial en sombra.
 *
 * Dos columnas nuevas en `face_identifications`:
 *  - `proposalSeenAt` (timestamptz NULL): cuándo se le mostró al revisor lo que
 *    el sistema propuso. NULL = todavía no se ha visto. Lo fija
 *    `GET /biometrics/review/passages/:id/proposal` la primera vez.
 *  - `proposalSeen` (boolean NULL): valor FIJADO al guardar la revisión
 *    (`proposalSeenAt IS NOT NULL` en la primera revisión; `true` al corregir).
 *    NULL en las filas revisadas antes de esta migración y en las pendientes:
 *    las revisadas antes se tratan como "vistas" (no a ciegas). No se rellenan.
 *
 * `up` es idempotente (`IF NOT EXISTS`); `down` borra ambas columnas (los
 * datos de ciegas se pierden, el resto de la revisión no se toca).
 */
export class FaceReviewBlind1791840000000 implements MigrationInterface {
  name = 'FaceReviewBlind1791840000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "face_identifications" ADD COLUMN IF NOT EXISTS "proposalSeenAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" ADD COLUMN IF NOT EXISTS "proposalSeen" boolean`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "face_identifications" DROP COLUMN IF EXISTS "proposalSeen"`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" DROP COLUMN IF EXISTS "proposalSeenAt"`,
    );
  }
}
