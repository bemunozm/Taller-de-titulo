import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rediseño de Auditoría: texto legible de la entidad afectada
 * (`audit_logs.entityLabel`, `varchar(200)` nulo). Lo fija quien escribe la
 * fila (interceptor y escritores directos): nombre de cámara, rol o permiso,
 * identificador de unidad, patente enmascarada, ubicación del hub. Las filas
 * anteriores quedan en NULL (no se puede reconstruir sin consultar cada
 * entidad, y las eliminadas ya no existen).
 *
 * Idempotente (`IF NOT EXISTS` / `IF EXISTS`), como las anteriores. `down`
 * quita la columna (el texto se pierde; el resto de la fila no se toca).
 */
export class AuditEntityLabel1791751000000 implements MigrationInterface {
  name = 'AuditEntityLabel1791751000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "entityLabel" character varying(200)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_logs" DROP COLUMN IF EXISTS "entityLabel"`,
    );
  }
}
