import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Imágenes en Cloudflare R2 (contracts/media-storage.json). SOLO agrega:
 *
 *  1. `media_outbox`: cola de respaldo (clave, content-type, bytes) de lo que la
 *     ingesta no pudo subir a R2; un job la vacía. Clave de objeto ÚNICA.
 *  2. Columnas con la CLAVE del objeto (nunca sale en una respuesta HTTP):
 *     `anomaly_events.snapshotKey`, `pedestrian_passages.snapshotKey`,
 *     `plate_detections.plateCropKey` y `fullFrameKey`, `user.profilePictureKey`.
 *
 * Las columnas legacy (`snapshotJpegB64`, `meta.snapshot_jpeg_b64`,
 * `full_frame_path`, `user.profilePicture`) NO se tocan: dejan de escribirse y
 * el traspaso idempotente (media-backfill) las vacía; se eliminan en un PR
 * posterior. Aditiva y re-ejecutable: no modifica datos.
 */
export class MediaOnR21791640000000 implements MigrationInterface {
  name = 'MediaOnR21791640000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "media_outbox" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "objectKey" character varying(512) NOT NULL, "contentType" character varying(64) NOT NULL, "body" bytea NOT NULL, "sizeBytes" integer NOT NULL, "attempts" integer NOT NULL DEFAULT '0', "nextAttemptAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastError" character varying(128), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_aa7595be77e116ea7696959e92c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_media_outbox_object_key" ON "media_outbox" ("objectKey") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_media_outbox_next_attempt" ON "media_outbox" ("nextAttemptAt") `,
    );
    await queryRunner.query(
      `ALTER TABLE "anomaly_events" ADD "snapshotKey" character varying(512)`,
    );
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" ADD "snapshotKey" character varying(512)`,
    );
    await queryRunner.query(
      `ALTER TABLE "plate_detections" ADD "plateCropKey" character varying(512)`,
    );
    await queryRunner.query(
      `ALTER TABLE "plate_detections" ADD "fullFrameKey" character varying(512)`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD "profilePictureKey" character varying(512)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN "profilePictureKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "plate_detections" DROP COLUMN "fullFrameKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "plate_detections" DROP COLUMN "plateCropKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" DROP COLUMN "snapshotKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "anomaly_events" DROP COLUMN "snapshotKey"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_media_outbox_next_attempt"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_media_outbox_object_key"`);
    await queryRunner.query(`DROP TABLE "media_outbox"`);
  }
}
