import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historial de ocupación de las unidades (`unit_occupancies`): qué familia
 * vivió en qué unidad y entre qué fechas (`endedAt = NULL` = vigente).
 *
 *  - Índices UNIQUE PARCIALES `WHERE "endedAt" IS NULL`: como máximo una fila
 *    vigente por unidad y una por familia (TypeORM no expresa el `WHERE`; la
 *    entidad los declara con `synchronize: false`). Además de ser la verdad
 *    de la regla "una familia activa por unidad", cierran la carrera de dos
 *    asignaciones simultáneas (la segunda responde 409).
 *  - Backfill: una fila vigente por cada familia ACTIVA con unidad hoy, con
 *    `startedAt` = momento de esta migración (lo anterior no se puede
 *    reconstruir). Una familia inactiva que conserva su unidad no la ocupa, así
 *    que no recibe fila. Si dos familias activas apuntaran a la misma unidad
 *    (la regla vivía solo en el servicio y tenía una carrera), conserva la fila
 *    de la más antigua: el resto no se toca ni se reasigna.
 *
 * Idempotente (`IF NOT EXISTS`, constraints con `DROP ... IF EXISTS` previo y
 * backfill con `ON CONFLICT DO NOTHING`), como la `1791740000000`.
 *
 * `down` borra la tabla (el historial se pierde; las familias y unidades no se
 * tocan).
 */
export class UnitOccupancies1791741000000 implements MigrationInterface {
  name = 'UnitOccupancies1791741000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "unit_occupancies" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organizationId" uuid, "unitId" uuid NOT NULL, "familyId" uuid NOT NULL, "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "endedAt" TIMESTAMP WITH TIME ZONE, "startedById" uuid, "endedById" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_488b82a7ed7c22d52855382ff15" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_2c7b8b1b37ce539305f9782a5c" ON "unit_occupancies" ("organizationId") `,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_unit_occupancies_unit_started" ON "unit_occupancies" ("unitId", "startedAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_unit_occupancies_family" ON "unit_occupancies" ("familyId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_unit_occupancies_open_unit" ON "unit_occupancies" ("unitId") WHERE "endedAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_unit_occupancies_open_family" ON "unit_occupancies" ("familyId") WHERE "endedAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "unit_occupancies" DROP CONSTRAINT IF EXISTS "FK_468e03682ecbf4fbaeb1da2ecd4"`,
    );
    await queryRunner.query(
      `ALTER TABLE "unit_occupancies" ADD CONSTRAINT "FK_468e03682ecbf4fbaeb1da2ecd4" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "unit_occupancies" DROP CONSTRAINT IF EXISTS "FK_52501c9de76bf47067be630ee18"`,
    );
    await queryRunner.query(
      `ALTER TABLE "unit_occupancies" ADD CONSTRAINT "FK_52501c9de76bf47067be630ee18" FOREIGN KEY ("familyId") REFERENCES "families"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );

    // Si dos familias ACTIVAS apuntan a la misma unidad (la regla vivía solo en
    // el servicio), DISTINCT ON + ORDER BY deja la fila vigente a la familia
    // MÁS ANTIGUA de la unidad ("createdAt" ASC, desempate por "id" ASC). La
    // otra queda sin fila (no se toca ni se reasigna; el servicio no reconcilia
    // su ocupación mientras no cambie su unidad ni su "active"). `ON CONFLICT
    // DO NOTHING` (índices únicos parciales) hace re-ejecutable el backfill.
    await queryRunner.query(
      `INSERT INTO "unit_occupancies" ("organizationId", "unitId", "familyId", "startedAt")
       SELECT DISTINCT ON (f."unit_id") f."organizationId", f."unit_id", f."id", now()
         FROM "families" f
         INNER JOIN "units" u ON u."id" = f."unit_id" AND u."deletedAt" IS NULL
        WHERE f."active" = true
          AND f."deletedAt" IS NULL
        ORDER BY f."unit_id", f."createdAt" ASC, f."id" ASC
       ON CONFLICT DO NOTHING`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "unit_occupancies" DROP CONSTRAINT "FK_52501c9de76bf47067be630ee18"`,
    );
    await queryRunner.query(
      `ALTER TABLE "unit_occupancies" DROP CONSTRAINT "FK_468e03682ecbf4fbaeb1da2ecd4"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_unit_occupancies_open_family"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_unit_occupancies_open_unit"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_unit_occupancies_family"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_unit_occupancies_unit_started"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_2c7b8b1b37ce539305f9782a5c"`,
    );
    await queryRunner.query(`DROP TABLE "unit_occupancies"`);
  }
}
