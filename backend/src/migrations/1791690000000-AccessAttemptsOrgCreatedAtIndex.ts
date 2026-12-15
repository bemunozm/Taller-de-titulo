import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Índice compuesto `(organizationId, createdAt DESC)` en `access_attempts`:
 * respalda los listados de trazabilidad por condominio, del más reciente al
 * más antiguo (hoy solo había un índice por `organizationId`). Idempotente.
 */
export class AccessAttemptsOrgCreatedAtIndex1791690000000
  implements MigrationInterface
{
  name = 'AccessAttemptsOrgCreatedAtIndex1791690000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_access_attempts_org_created_at" ON "access_attempts" ("organizationId", "createdAt" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_access_attempts_org_created_at"`,
    );
  }
}
