import type { QueryRunner } from 'typeorm';
import { MediaRetentionIndexes1791650000000 } from '../1791650000000-MediaRetentionIndexes';

function fakeRunner() {
  const query = jest.fn().mockResolvedValue(undefined);
  return { runner: { query } as unknown as QueryRunner, query };
}

const sqlOf = (query: jest.Mock): string[] =>
  (query.mock.calls as Array<[string]>).map(([sql]) => sql);

/**
 * Índices parciales del barrido de imágenes tras mover las imágenes a R2. La
 * deriva real la comprueba `npm run migration:check` (necesita una BD); acá se
 * fija que los predicados coincidan con el SQL del barrido y que `down`
 * restituya el índice anterior.
 */
describe('MediaRetentionIndexes', () => {
  it('up recrea IDX_plate_detections_with_images con las claves de R2 y las columnas legacy', async () => {
    const { runner, query } = fakeRunner();

    await new MediaRetentionIndexes1791650000000().up(runner);

    const sql = sqlOf(query);
    expect(sql[0]).toBe(
      `DROP INDEX "public"."IDX_plate_detections_with_images"`,
    );
    expect(sql[1]).toContain('CREATE INDEX "IDX_plate_detections_with_images"');
    // Mismo predicado que HAS_DETECTION_IMAGE_SQL (retention.repository.ts).
    expect(sql[1]).toContain(
      `WHERE ("plateCropKey" IS NOT NULL OR "fullFrameKey" IS NOT NULL OR "full_frame_path" IS NOT NULL OR (jsonb_typeof("meta") = 'object' AND "meta" ? 'snapshot_jpeg_b64'))`,
    );
  });

  it('up crea los índices parciales de anomalías y pasos (clave o legacy)', async () => {
    const { runner, query } = fakeRunner();

    await new MediaRetentionIndexes1791650000000().up(runner);

    const sql = sqlOf(query).join('\n');
    expect(sql).toContain(
      'CREATE INDEX "IDX_anomaly_events_with_snapshot" ON "anomaly_events" ("timestamp") WHERE ("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL)',
    );
    expect(sql).toContain(
      'CREATE INDEX "IDX_pedestrian_passages_with_snapshot" ON "pedestrian_passages" ("crossedAt") WHERE ("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL)',
    );
  });

  it('solo toca índices (ningún dato)', async () => {
    const { runner, query } = fakeRunner();
    const migration = new MediaRetentionIndexes1791650000000();

    await migration.up(runner);
    await migration.down(runner);

    for (const sql of sqlOf(query)) {
      expect(sql).toMatch(/^(DROP INDEX|CREATE INDEX)/);
    }
  });

  it('down quita los índices nuevos y restituye el anterior (solo legacy)', async () => {
    const { runner, query } = fakeRunner();

    await new MediaRetentionIndexes1791650000000().down(runner);

    const sql = sqlOf(query);
    expect(sql.slice(0, 3).every((s) => s.startsWith('DROP INDEX'))).toBe(true);
    expect(sql[3]).toContain(
      `WHERE ("full_frame_path" IS NOT NULL OR (jsonb_typeof("meta") = 'object' AND "meta" ? 'snapshot_jpeg_b64'))`,
    );
  });
});
