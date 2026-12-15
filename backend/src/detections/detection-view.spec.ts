import { toDetectionView, withDetectionView } from './detection-view';
import type { PlateDetection } from './entities/plate-detection.entity';

const KEY_CROP =
  'org/11111111-1111-4111-8111-111111111111/plates/2026/12/04/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-crop.jpg';
const KEY_FRAME =
  'org/11111111-1111-4111-8111-111111111111/plates/2026/12/04/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-frame.jpg';

function detection(overrides: Partial<PlateDetection> = {}): PlateDetection {
  return {
    id: 'd1',
    organizationId: '11111111-1111-4111-8111-111111111111',
    cameraId: 'cam',
    plate: 'ABCD12',
    plate_raw: null,
    det_confidence: 0.9,
    ocr_confidence: 0.9,
    full_frame_path: '/data/lpr/frame.jpg',
    plateCropKey: null,
    fullFrameKey: null,
    meta: { direction: 'entry', confirmed_by: 'frames' },
    ...overrides,
  } as PlateDetection;
}

describe('toDetectionView', () => {
  it('quita claves, ruta legacy y base64 de meta; conserva el resto', () => {
    const view = toDetectionView(
      detection({
        plateCropKey: KEY_CROP,
        fullFrameKey: KEY_FRAME,
        meta: {
          direction: 'entry',
          snapshot_jpeg_b64: '/9j/AAAA',
          full_frame_jpeg_b64: '/9j/BBBB',
          bbox: [1, 2, 3, 4],
        } as PlateDetection['meta'],
      }),
    );

    expect(view).toMatchObject({
      id: 'd1',
      plate: 'ABCD12',
      hasCrop: true,
      hasFrame: true,
      meta: { direction: 'entry', bbox: [1, 2, 3, 4] },
    });
    const json = JSON.stringify(view);
    expect(json).not.toContain('/9j/');
    expect(json).not.toContain('org/');
    for (const field of [
      'plateCropKey',
      'fullFrameKey',
      'full_frame_path',
      'snapshot_jpeg_b64',
      'full_frame_jpeg_b64',
    ]) {
      expect(json).not.toContain(field);
    }
  });

  it('hasCrop también con el recorte legacy en meta (transición); hasFrame solo con clave', () => {
    const view = toDetectionView(
      detection({
        meta: { snapshot_jpeg_b64: '/9j/AAAA' },
      }),
    );

    expect(view.hasCrop).toBe(true);
    expect(view.hasFrame).toBe(false);
    expect(JSON.stringify(view)).not.toContain('/9j/');
  });

  it('sin imágenes: ambos flags en false; meta null se respeta', () => {
    const view = toDetectionView(detection({ meta: null }));

    expect(view).toMatchObject({ hasCrop: false, hasFrame: false, meta: null });
  });

  it('no muta la entidad', () => {
    const original = detection({ plateCropKey: KEY_CROP });

    toDetectionView(original);

    expect(original.plateCropKey).toBe(KEY_CROP);
    expect(original.full_frame_path).toBe('/data/lpr/frame.jpg');
  });
});

describe('withDetectionView', () => {
  it('reemplaza attempt.detection por su vista pública', () => {
    const source = {
      id: 'a1',
      detection: detection({ plateCropKey: KEY_CROP }),
    };
    const attempt = withDetectionView(source);

    expect(attempt.detection).toMatchObject({ hasCrop: true });
    expect(JSON.stringify(attempt)).not.toContain('plateCropKey');
  });

  it('sin detección cargada la deja como está', () => {
    const bare = { id: 'a1', detection: undefined };
    const nulled = { id: 'a1', detection: null };
    expect(withDetectionView(bare)).toEqual({ id: 'a1' });
    expect(withDetectionView(nulled)).toEqual({ id: 'a1', detection: null });
  });
});
