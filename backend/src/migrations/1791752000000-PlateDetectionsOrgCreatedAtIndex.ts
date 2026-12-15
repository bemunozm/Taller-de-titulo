import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `plate_detections ("organizationId", "createdAt")`: hasta ahora la tabla solo
 * tenía el índice por `organizationId` (y los parciales de retención). Las
 * consultas del dashboard (detecciones de hoy/semana/mes, confianza promedio de
 * 24 h, tendencia, tiempos de respuesta del resumen) filtran por condominio y
 * rango de fecha, así que recorrían todas las detecciones del condominio. La
 * tabla crece sin tope (la retención anonimiza pero no borra filas).
 *
 * Idempotente. Se crea dentro de la transacción de la migración (bloquea
 * escrituras mientras se construye): la tabla es chica a escala de piloto.
 *
 * Por qué NO `CREATE INDEX CONCURRENTLY` con `transaction = false`: el proyecto
 * corre las migraciones con el modo por defecto de TypeORM
 * (`migrationsTransactionMode: 'all'`, ver `database/typeorm-options.ts` y
 * `docker-entrypoint.sh`: UNA transacción para todas las pendientes, para no
 * arrancar nunca contra un esquema a medias). En ese modo TypeORM se niega a
 * ejecutar CUALQUIER migración que declare `transaction` (lanza
 * `ForbiddenTransactionModeOverrideError`), así que declararlo rompería el
 * arranque; y pasar a `'each'` cambiaría la atomicidad de todas las migraciones.
 * Si en producción la tabla ya fuera grande, crear el índice antes y a mano:
 * `CREATE INDEX CONCURRENTLY IF NOT EXISTS "IDX_plate_detections_org_created_at"
 * ON "plate_detections" ("organizationId", "createdAt")`; esta migración, al ser
 * idempotente (`IF NOT EXISTS`), lo encuentra y no hace nada.
 */
export class PlateDetectionsOrgCreatedAtIndex1791752000000
  implements MigrationInterface
{
  name = 'PlateDetectionsOrgCreatedAtIndex1791752000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_plate_detections_org_created_at" ON "plate_detections" ("organizationId", "createdAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_plate_detections_org_created_at"`,
    );
  }
}
