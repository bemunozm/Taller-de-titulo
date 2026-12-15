import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Marca el origen de una visita: `requestedFromConcierge` = nació como
 * solicitud del conserje digital / citófono (no como invitación de la
 * familia). Esas visitas son el registro de un intento de ingreso y la familia
 * no las puede eliminar.
 *
 * El respaldo marca las visitas ya enlazadas desde una sesión del conserje
 * (`concierge_sessions."createdVisitId"`). Idempotente.
 */
export class VisitRequestedFromConcierge1791670000000
  implements MigrationInterface
{
  name = 'VisitRequestedFromConcierge1791670000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "visits" ADD COLUMN IF NOT EXISTS "requestedFromConcierge" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `UPDATE "visits" SET "requestedFromConcierge" = true WHERE "id" IN (SELECT "createdVisitId" FROM "concierge_sessions" WHERE "createdVisitId" IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "visits" DROP COLUMN IF EXISTS "requestedFromConcierge"`,
    );
  }
}
