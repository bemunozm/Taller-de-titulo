import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Kiosco virtual (docs/modulos/kiosco-virtual.md): identidad pública de un
 * condominio para el QR impreso en el acceso.
 *
 *  - `hubs_type_enum` gana `virtual-kiosk`.
 *  - `hubs.publicAccessToken` (varchar(64) NULL): identificador público
 *    (128 bits, base64url) que va impreso en el afiche. Índice ÚNICO
 *    `IDX_hubs_public_access_token` (Postgres admite varios NULL).
 *  - `hubs.publicAccessTokenRotatedAt` (timestamptz NULL).
 *
 * `ADD VALUE IF NOT EXISTS` es re-ejecutable y, desde Postgres 12, puede ir
 * dentro de la transacción de `migration:run` mientras ninguna sentencia de
 * esa misma transacción use el valor nuevo (esta no lo usa).
 */
export class VirtualKiosk1791870000000 implements MigrationInterface {
  name = 'VirtualKiosk1791870000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."hubs_type_enum" ADD VALUE IF NOT EXISTS 'virtual-kiosk'`,
    );
    await queryRunner.query(
      `ALTER TABLE "hubs" ADD COLUMN IF NOT EXISTS "publicAccessToken" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "hubs" ADD COLUMN IF NOT EXISTS "publicAccessTokenRotatedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_hubs_public_access_token" ON "hubs" ("publicAccessToken")`,
    );
  }

  /**
   * Postgres no permite quitar un valor de un enum (`ALTER TYPE ... DROP
   * VALUE` no existe): habría que recrear el tipo y reescribir la columna. Por
   * eso el down():
   * 1. Desactiva los hubs `virtual-kiosk` (el código anterior no conoce el tipo
   *    y no debe tratarlos como dispositivos activos) y borra su token.
   * 2. Quita el índice y las dos columnas.
   * El valor 'virtual-kiosk' se queda en `hubs_type_enum`. Tras revertir,
   * `npm run migration:check` reporta drift en ese enum: es esperado y no
   * afecta la operación, porque el código anterior nunca escribe ese valor.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "hubs" SET "active" = false WHERE "type" = 'virtual-kiosk'`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_hubs_public_access_token"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hubs" DROP COLUMN IF EXISTS "publicAccessTokenRotatedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hubs" DROP COLUMN IF EXISTS "publicAccessToken"`,
    );
  }
}
