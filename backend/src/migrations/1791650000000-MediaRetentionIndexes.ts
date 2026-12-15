import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Índices PARCIALES del barrido de imágenes de la retención tras mover las
 * imágenes a Cloudflare R2 (contracts/media-storage.json). Mismo patrón que
 * `PrivacyRetention`: TypeORM no expresa índices parciales, las entidades los
 * declaran con `@Index(nombre, { synchronize: false })` y las expresiones son
 * las MISMAS del SQL del barrido (privacy/retention-sql.ts y
 * retention.repository.ts).
 *
 *  - `IDX_plate_detections_with_images` se recrea (mismo nombre) con la clave
 *    del recorte y del cuadro además de las columnas legacy.
 *  - `IDX_anomaly_events_with_snapshot` y `IDX_pedestrian_passages_with_snapshot`
 *    (nuevos): el barrido de imágenes solo mira las filas con foto.
 * Solo índices: no toca datos.
 */
export class MediaRetentionIndexes1791650000000 implements MigrationInterface {
  name = 'MediaRetentionIndexes1791650000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_plate_detections_with_images"`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_plate_detections_with_images" ON "plate_detections" ("createdAt") WHERE ("plateCropKey" IS NOT NULL OR "fullFrameKey" IS NOT NULL OR "full_frame_path" IS NOT NULL OR (jsonb_typeof("meta") = 'object' AND "meta" ? 'snapshot_jpeg_b64'))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_anomaly_events_with_snapshot" ON "anomaly_events" ("timestamp") WHERE ("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_pedestrian_passages_with_snapshot" ON "pedestrian_passages" ("crossedAt") WHERE ("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_pedestrian_passages_with_snapshot"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_anomaly_events_with_snapshot"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_plate_detections_with_images"`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_plate_detections_with_images" ON "plate_detections" ("createdAt") WHERE ("full_frame_path" IS NOT NULL OR (jsonb_typeof("meta") = 'object' AND "meta" ? 'snapshot_jpeg_b64'))`,
    );
  }
}
