import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rediseño de Unidades y Familias: todo borrado es lógico y restaurable.
 *
 *  - `units`: `deletedAt`/`deletedById` (borrado lógico) y
 *    `deactivatedAt`/`deactivatedById` ("Desactivada el … por …"). Las unidades
 *    que ya estaban inactivas reciben `deactivatedAt = updatedAt` (la fecha más
 *    cercana que se conserva; quién las desactivó no se puede reconstruir).
 *  - `units.block`/`number` pasan a varchar(16) y `identifier` a varchar(40):
 *    el DTO del masivo ya aceptaba 16 pero la columna era 10 (un valor de 11 a
 *    16 caracteres pasaba la validación y fallaba en la BD).
 *  - `UQ_units_organization_identifier` pasa a PARCIAL (`WHERE "deletedAt" IS
 *    NULL`, siempre `NULLS NOT DISTINCT`): una unidad eliminada libera su
 *    identificador; una desactivada lo sigue ocupando.
 *  - `families`: `deletedAt`/`deletedById`.
 *
 * Sin FK en los `*ById` (trazabilidad, como `visits.deletedById`). Idempotente
 * (`IF NOT EXISTS` / `IF EXISTS`). Los índices parciales no los expresa
 * TypeORM: las entidades los declaran con `synchronize: false`.
 *
 * `down`: devuelve el índice único completo (falla si ya hay dos unidades del
 * mismo condominio con el mismo identificador, una viva y otra eliminada:
 * resolver antes) y los largos originales (falla si hay valores más largos).
 * Las unidades y familias ya eliminadas vuelven a aparecer al quitar
 * `deletedAt`.
 */
export class UnitsFamiliesSoftDelete1791740000000
  implements MigrationInterface
{
  name = 'UnitsFamiliesSoftDelete1791740000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Módulo de auditoría `UNITS` (se agrega AL FINAL; Postgres no permite quitarlo).
    await queryRunner.query(
      `ALTER TYPE "public"."audit_logs_module_enum" ADD VALUE IF NOT EXISTS 'UNITS'`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "deletedById" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "deactivatedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "deactivatedById" uuid`,
    );
    await queryRunner.query(
      `UPDATE "units" SET "deactivatedAt" = "updatedAt" WHERE "active" = false AND "deactivatedAt" IS NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "units" ALTER COLUMN "block" TYPE character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ALTER COLUMN "number" TYPE character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ALTER COLUMN "identifier" TYPE character varying(40)`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_units_organization_identifier"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_units_organization_identifier" ON "units" ("organizationId", "identifier") NULLS NOT DISTINCT WHERE "deletedAt" IS NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "families" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "families" ADD COLUMN IF NOT EXISTS "deletedById" uuid`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "families" DROP COLUMN IF EXISTS "deletedById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "families" DROP COLUMN IF EXISTS "deletedAt"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_units_organization_identifier"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_units_organization_identifier" ON "units" ("organizationId", "identifier") NULLS NOT DISTINCT`,
    );

    await queryRunner.query(
      `ALTER TABLE "units" ALTER COLUMN "identifier" TYPE character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ALTER COLUMN "number" TYPE character varying(10)`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" ALTER COLUMN "block" TYPE character varying(10)`,
    );

    await queryRunner.query(
      `ALTER TABLE "units" DROP COLUMN IF EXISTS "deactivatedById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" DROP COLUMN IF EXISTS "deactivatedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" DROP COLUMN IF EXISTS "deletedById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "units" DROP COLUMN IF EXISTS "deletedAt"`,
    );
  }
}
