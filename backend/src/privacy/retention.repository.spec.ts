import type { DataSource } from 'typeorm';
import { RetentionRepository } from './retention.repository';
import { SET_BASED_SWEEPS } from './retention-sql';

/** Repositorio sobre un DataSource doble que graba el SQL y devuelve `rows`. */
function build(rows: unknown[] = [{ affected: 1, count: 1 }]) {
  const query = jest.fn().mockResolvedValue(rows);
  return {
    query,
    repository: new RetentionRepository({ query } as unknown as DataSource),
  };
}

const anomalies = SET_BASED_SWEEPS.find((s) => s.category === 'anomalies')!;

const passages = SET_BASED_SWEEPS.find(
  (s) => s.category === 'pedestrianPassages',
)!;

const READ_ABC = [
  { id: 'a', plateCropKey: 'c1', fullFrameKey: null },
  { id: 'b', plateCropKey: null, fullFrameKey: 'f2' },
  { id: 'c', plateCropKey: null, fullFrameKey: null },
].map((row) => ({ ...row }));

describe('RetentionRepository: imágenes en R2', () => {
  it('detectionImages: busca por clave o legacy y selecciona las claves (no la ruta)', async () => {
    const { query, repository } = build([
      { id: 'd1', plateCropKey: 'k/crop.jpg', fullFrameKey: null },
    ]);

    await expect(
      repository.findDetectionImageBatch(30, 500, ['x']),
    ).resolves.toEqual([
      { id: 'd1', plateCropKey: 'k/crop.jpg', fullFrameKey: null },
    ]);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('SELECT "id", "plateCropKey", "fullFrameKey"');
    expect(sql).toContain(
      '"plateCropKey" IS NOT NULL OR "fullFrameKey" IS NOT NULL OR "full_frame_path" IS NOT NULL',
    );
    expect(params).toEqual([30, ['x'], 500]);
  });

  it('clearDetectionImages: legacy siempre; cada clave solo donde el objeto se borró', async () => {
    const { query, repository } = build([{ affected: 3 }]);

    await expect(
      repository.clearDetectionImages(['a', 'b', 'c'], {
        cropIds: ['a', 'b'],
        frameIds: ['a'],
        read: READ_ABC,
      }),
    ).resolves.toBe(3);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('"full_frame_path" = NULL');
    expect(sql).toContain(
      `"plateCropKey" = CASE WHEN d."id" = ANY($2::uuid[]) THEN NULL ELSE d."plateCropKey" END`,
    );
    expect(sql).toContain(
      `"fullFrameKey" = CASE WHEN d."id" = ANY($3::uuid[]) THEN NULL ELSE d."fullFrameKey" END`,
    );
    // Parámetros del unnest con su signo `$` (un `unnest(4::uuid[])` falló en Postgres).
    expect(sql).toContain(
      'unnest($4::uuid[], $5::text[], $6::text[]) AS r("rowId", "rowCrop", "rowFrame")',
    );
    // Condicionado a las claves LEÍDAS (carrera con el traspaso).
    expect(sql).toContain(
      'd."plateCropKey" IS NOT DISTINCT FROM r."rowCrop" AND d."fullFrameKey" IS NOT DISTINCT FROM r."rowFrame"',
    );
    expect(params).toEqual([
      ['a', 'b', 'c'],
      ['a', 'b'],
      ['a'],
      ['a', 'b', 'c'],
      ['c1', null, null],
      [null, 'f2', null],
    ]);
  });

  it('clearDetectionImages sin ids no toca la BD', async () => {
    const { query, repository } = build();

    await repository.clearDetectionImages([], {
      cropIds: [],
      frameIds: [],
      read: [],
    });

    expect(query).not.toHaveBeenCalled();
  });

  it('anonymizeDetections: claves de R2 condicionadas por id y la ruta legacy siempre a null', async () => {
    const { query, repository } = build([{ detections: 1, accessAttempts: 0 }]);

    await repository.anonymizeDetections(['a'], {
      cropIds: ['a'],
      frameIds: [],
      read: [{ id: 'a', plateCropKey: 'k/a-crop.jpg', fullFrameKey: null }],
    });

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('"full_frame_path" = NULL');
    expect(sql).toContain(
      '"plateCropKey" = CASE WHEN d."id" = ANY($2::uuid[])',
    );
    expect(sql).toContain(
      '"fullFrameKey" = CASE WHEN d."id" = ANY($5::uuid[])',
    );
    expect((params as unknown[][])[1]).toEqual(['a']);
    expect((params as unknown[][])[4]).toEqual([]);
    // Solo si las claves siguen siendo las leídas.
    expect(sql).toContain('d."plateCropKey" IS NOT DISTINCT FROM r."rowCrop"');
    expect(sql).toContain('d."fullFrameKey" IS NOT DISTINCT FROM r."rowFrame"');
    expect((params as unknown[][]).slice(5)).toEqual([
      ['a'],
      ['k/a-crop.jpg'],
      [null],
    ]);
  });

  it('findDisabledUsersToAnonymize: una cuenta ya anonimizada con la clave de la foto pendiente se reintenta', async () => {
    const { query, repository } = build([{ id: 'u1' }]);

    await repository.findDisabledUsersToAnonymize(30, 50, []);

    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toContain('"profilePictureKey" IS NOT NULL');
  });

  it('findMediaBatch / applyMediaBatch: leen la clave y aplican solo a los ids dados', async () => {
    const { query, repository } = build([{ id: 'a1', mediaKey: 'k.jpg' }]);

    await expect(
      repository.findMediaBatch(anomalies, 90, 500, []),
    ).resolves.toEqual([{ id: 'a1', mediaKey: 'k.jpg' }]);

    query.mockResolvedValueOnce([{ affected: 2 }]);
    await expect(
      repository.applyMediaBatch(anomalies, [
        { id: 'a1', mediaKey: 'k.jpg' },
        { id: 'a2', mediaKey: null },
      ]),
    ).resolves.toBe(2);
    await expect(repository.applyMediaBatch(anomalies, [])).resolves.toBe(0);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('findMediaBatch de pasos peatonales: lee también la clave del rostro (extraKeys)', async () => {
    const { query, repository } = build([
      { id: 'p1', mediaKey: 'k.jpg', extraKey0: 'k-face.jpg' },
      { id: 'p2', mediaKey: null, extraKey0: null },
    ]);

    await expect(
      repository.findMediaBatch(passages, 90, 500, []),
    ).resolves.toEqual([
      { id: 'p1', mediaKey: 'k.jpg', extraKeys: ['k-face.jpg'] },
      { id: 'p2', mediaKey: null, extraKeys: [null] },
    ]);
    expect((query.mock.calls[0] as [string])[0]).toContain(
      '"faceKey" AS "extraKey0"',
    );
  });
});
