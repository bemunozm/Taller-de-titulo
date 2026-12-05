import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Borrado lógico de visitas (`DELETE /visits/:id` ya no borra la fila).
 *
 *  - `deletedAt` (`@DeleteDateColumn`) y `deletedById` (quién eliminó; sin FK:
 *    es un dato de trazabilidad que no debe impedir borrar al usuario).
 *  - `IDX_visits_not_deleted_org_created`: índice PARCIAL de las visitas no
 *    eliminadas por condominio y fecha de creación, la lectura de los
 *    listados y del panel. TypeORM no expresa índices parciales; la entidad lo
 *    declara con `@Index(nombre, { synchronize: false })` (mismo patrón que
 *    `PrivacyRetention`).
 *
 * El índice único de `qrCode` NO cambia: la fila eliminada conserva su código
 * (128 bits aleatorios: no hay colisión posible en la práctica) y las
 * búsquedas por QR ya excluyen las eliminadas.
 *
 * Idempotente (`IF NOT EXISTS` / `IF EXISTS`): se puede reaplicar sobre una
 * base donde se agregaron a mano.
 */
export class VisitSoftDelete1791660000000 implements MigrationInterface {
  name = 'VisitSoftDelete1791660000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "visits" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "visits" ADD COLUMN IF NOT EXISTS "deletedById" uuid`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_visits_not_deleted_org_created" ON "visits" ("organizationId", "createdAt" DESC) WHERE "deletedAt" IS NULL`,
    );
  }

  /**
   * Atención: al quitar `deletedAt`, las visitas ya eliminadas vuelven a
   * aparecer en los listados (el estado terminal con que se eliminaron se
   * conserva). Revertir tiene sentido solo antes de usar el borrado lógico.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_visits_not_deleted_org_created"`,
    );
    await queryRunner.query(
      `ALTER TABLE "visits" DROP COLUMN IF EXISTS "deletedById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "visits" DROP COLUMN IF EXISTS "deletedAt"`,
    );
  }
}
