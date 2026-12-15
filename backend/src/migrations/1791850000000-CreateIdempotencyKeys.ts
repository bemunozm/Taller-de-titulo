import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Creación idempotente de visitas y vehículos (cabecera `Idempotency-Key`).
 *
 * En `visits` y `vehicles`:
 *  - `idempotencyKey` (uuid NULL): la clave con la que se creó la fila.
 *  - `idempotencyActorId` (uuid NULL): quién la envió. Sin FK: es un dato de
 *    trazabilidad que no debe impedir borrar al usuario.
 *  - `idempotencyBodyHash` (char(64) NULL): SHA-256 del cuerpo del primer
 *    intento; una repetición con otros datos se rechaza (422).
 *  - Índice ÚNICO PARCIAL `(organizationId, idempotencyActorId, idempotencyKey)`
 *    solo de las filas con clave. `NULLS NOT DISTINCT` (Postgres 15, mismo
 *    criterio que `PerOrganizationUniqueness`) para que una escritura sin
 *    condominio (super-administrador) también quede protegida. TypeORM no
 *    expresa índices parciales: las entidades lo declaran con
 *    `@Index(nombre, { synchronize: false })`.
 *
 * Las filas existentes quedan con las dos columnas en NULL (no entran al
 * índice). Idempotente (`IF NOT EXISTS` / `IF EXISTS`).
 */
export class CreateIdempotencyKeys1791850000000 implements MigrationInterface {
  name = 'CreateIdempotencyKeys1791850000000';

  private static readonly TABLES: ReadonlyArray<{
    table: string;
    index: string;
  }> = [
    { table: 'visits', index: 'UQ_visits_idempotency' },
    { table: 'vehicles', index: 'UQ_vehicles_idempotency' },
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const { table, index } of CreateIdempotencyKeys1791850000000.TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "idempotencyKey" uuid`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "idempotencyActorId" uuid`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "idempotencyBodyHash" character(64)`,
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "${index}" ON "${table}" ("organizationId", "idempotencyActorId", "idempotencyKey") NULLS NOT DISTINCT WHERE "idempotencyKey" IS NOT NULL`,
      );
    }
  }

  /** Quitar las columnas solo pierde la protección contra repeticiones; las filas no cambian. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const { table, index } of [
      ...CreateIdempotencyKeys1791850000000.TABLES,
    ].reverse()) {
      await queryRunner.query(`DROP INDEX IF EXISTS "public"."${index}"`);
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "idempotencyBodyHash"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "idempotencyActorId"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "idempotencyKey"`,
      );
    }
  }
}
