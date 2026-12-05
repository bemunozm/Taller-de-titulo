import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bitácora peatonal del Guardián: `pedestrian_passages`, una fila por paso de
 * una persona por la línea de paso de una cámara (dirección, hora y foto del
 * cuadro). Tabla propia, fuera de `anomaly_events`: un paso no pasa por la IA
 * ni por WebSocket.
 *  - `crossedAt` y `createdAt` son `timestamptz` (a propósito:
 *    `anomaly_events.timestamp` es `timestamp` sin zona y desfasa horas).
 *  - `cameraId` es el id REAL de la cámara, con FK `ON DELETE CASCADE`: borrar
 *    la cámara borra su bitácora.
 *  - Índices para el listado por condominio (más nuevo primero) y por cámara.
 * Tabla nueva: no toca datos existentes.
 */
export class PedestrianPassages1791630000000 implements MigrationInterface {
  name = 'PedestrianPassages1791630000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "pedestrian_passages" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organizationId" uuid NOT NULL, "cameraId" uuid NOT NULL, "direction" character varying(8) NOT NULL, "crossedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "trackId" integer, "confidence" double precision, "snapshotJpegB64" text, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b6445425edc1bf7ba53ea06daee" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_pedestrian_passages_org_crossed_at" ON "pedestrian_passages" ("organizationId", "crossedAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_pedestrian_passages_camera_crossed_at" ON "pedestrian_passages" ("cameraId", "crossedAt") `,
    );
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" ADD CONSTRAINT "FK_pedestrian_passages_camera" FOREIGN KEY ("cameraId") REFERENCES "camera"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" DROP CONSTRAINT "FK_pedestrian_passages_camera"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_pedestrian_passages_camera_crossed_at"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_pedestrian_passages_org_crossed_at"`,
    );
    await queryRunner.query(`DROP TABLE "pedestrian_passages"`);
  }
}
