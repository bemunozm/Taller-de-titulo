import { EMBEDDING_DIMENSIONS } from '../biometrics/biometrics.constants';

/** Vector de 512 float32 LE con norma 1 (determinista según `seed`). */
export function unitEmbedding(seed = 1): Buffer {
  const values = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
    Math.sin(seed * 31 + i * 0.37),
  );
  const norm = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0));
  const bytes = Buffer.alloc(EMBEDDING_DIMENSIONS * 4);
  values.forEach((value, i) => bytes.writeFloatLE(value / norm, i * 4));
  return bytes;
}

/** JPEG mínimo (solo la firma y relleno): suficiente para las validaciones por firma. */
export function fakeJpeg(size = 600): Buffer {
  const bytes = Buffer.alloc(size, 0x11);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  return bytes;
}

/** Cuerpo 200 de `POST /face/analyze` con una foto aceptada. */
export function acceptedAnalysisBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    accepted: true,
    reason: null,
    expected_pose: 'front',
    detected_pose: 'front',
    yaw: 1.5,
    pitch: -2,
    face_px: 220,
    quality: 0.91,
    embedding_b64: unitEmbedding().toString('base64'),
    aligned_jpeg_b64: fakeJpeg().toString('base64'),
    model: 'face-model-test',
    ...overrides,
  };
}

/** Cuerpo 200 con una foto rechazada. */
export function rejectedAnalysisBody(
  reason = 'blurry',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    accepted: false,
    reason,
    expected_pose: 'front',
    detected_pose: 'left',
    yaw: 40,
    pitch: 0,
    face_px: 180,
    quality: 0.2,
    embedding_b64: null,
    aligned_jpeg_b64: null,
    model: 'face-model-test',
    ...overrides,
  };
}

/**
 * JPEG con cabeceras bien formadas (SOI, SOF0 con `width` x `height`, SOS y EOI)
 * pero sin datos de imagen reales: suficiente para el validador de cabeceras
 * (`readJpegDimensions`), que no decodifica píxeles.
 */
export function headerJpeg(width = 112, height = 112): Buffer {
  const sof = Buffer.from([
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0x11, 0x22]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    sof,
    sos,
    Buffer.from([0xff, 0xd9]),
  ]);
}
