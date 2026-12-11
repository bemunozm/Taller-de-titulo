import {
  acceptedAnalysisBody,
  fakeJpeg,
  rejectedAnalysisBody,
  unitEmbedding,
} from '../test-utils/face-fixtures';
import {
  decodeAlignedJpeg,
  decodeEmbedding,
  FaceAnalysisInvalidResponseError,
  parseFaceAnalysis,
} from './face-analysis';

describe('parseFaceAnalysis (valida la respuesta del manager sin confiar en su forma)', () => {
  it('foto aceptada: vector de 2048 bytes, recorte JPEG y calidad', () => {
    const analysis = parseFaceAnalysis(acceptedAnalysisBody());

    expect(analysis.accepted).toBe(true);
    expect(analysis.embedding?.length).toBe(2048);
    expect(analysis.alignedJpeg?.[0]).toBe(0xff);
    expect(analysis).toMatchObject({
      reason: null,
      expectedPose: 'front',
      detectedPose: 'front',
      quality: 0.91,
      facePx: 220,
      model: 'face-model-test',
    });
  });

  it('foto rechazada: motivo conocido, sin vector ni recorte aunque el manager los mande', () => {
    const analysis = parseFaceAnalysis(
      rejectedAnalysisBody('wrong_pose', {
        embedding_b64: unitEmbedding().toString('base64'),
        aligned_jpeg_b64: fakeJpeg().toString('base64'),
      }),
    );

    expect(analysis).toMatchObject({
      accepted: false,
      reason: 'wrong_pose',
      detectedPose: 'left',
      embedding: null,
      alignedJpeg: null,
    });
  });

  it.each([
    'no_face',
    'multiple_faces',
    'face_too_small',
    'blurry',
    'wrong_pose',
    'low_quality',
  ])('acepta el motivo de rechazo %s', (reason) => {
    expect(parseFaceAnalysis(rejectedAnalysisBody(reason)).reason).toBe(reason);
  });

  it.each([
    ['null', null],
    ['un arreglo', []],
    ['un texto', 'ok'],
    ['sin accepted', { ...acceptedAnalysisBody(), accepted: undefined }],
    ['accepted como texto', acceptedAnalysisBody({ accepted: 'true' })],
    [
      'pose esperada desconocida',
      acceptedAnalysisBody({ expected_pose: 'back' }),
    ],
    ['modelo vacío', acceptedAnalysisBody({ model: '  ' })],
    ['modelo larguísimo', acceptedAnalysisBody({ model: 'm'.repeat(65) })],
    ['yaw no finito', acceptedAnalysisBody({ yaw: Number.POSITIVE_INFINITY })],
    ['yaw como texto', acceptedAnalysisBody({ yaw: '3' })],
    [
      'detected_pose largo',
      acceptedAnalysisBody({ detected_pose: 'x'.repeat(33) }),
    ],
    [
      'calidad ausente en una aceptada',
      acceptedAnalysisBody({ quality: null }),
    ],
    ['rechazo sin motivo', rejectedAnalysisBody('', { reason: null })],
    ['rechazo con motivo desconocido', rejectedAnalysisBody('too_dark')],
    ['aceptada sin vector', acceptedAnalysisBody({ embedding_b64: null })],
    ['aceptada sin recorte', acceptedAnalysisBody({ aligned_jpeg_b64: null })],
  ])('rechaza %s', (_name, body) => {
    expect(() => parseFaceAnalysis(body)).toThrow(
      FaceAnalysisInvalidResponseError,
    );
  });
});

describe('decodeEmbedding', () => {
  it('acepta 512 float32 LE finitos de norma 1', () => {
    expect(decodeEmbedding(unitEmbedding(7).toString('base64'))).toHaveLength(
      2048,
    );
  });

  it('acepta una norma dentro de la tolerancia (±0,02)', () => {
    const scaled = Buffer.from(unitEmbedding());
    for (let i = 0; i < 512; i++) {
      scaled.writeFloatLE(scaled.readFloatLE(i * 4) * 1.01, i * 4);
    }
    expect(() => decodeEmbedding(scaled.toString('base64'))).not.toThrow();
  });

  it.each([
    [
      'un largo distinto de 2048 bytes (más corto)',
      unitEmbedding().subarray(0, 2044),
    ],
    [
      'un largo distinto de 2048 bytes (más largo)',
      Buffer.concat([unitEmbedding(), Buffer.alloc(4)]),
    ],
  ])('rechaza %s', (_name, bytes) => {
    expect(() => decodeEmbedding(bytes.toString('base64'))).toThrow(
      FaceAnalysisInvalidResponseError,
    );
  });

  it('rechaza valores no finitos (NaN o Infinity)', () => {
    const withNaN = Buffer.from(unitEmbedding());
    withNaN.writeFloatLE(Number.NaN, 40);
    const withInf = Buffer.from(unitEmbedding());
    withInf.writeFloatLE(Number.POSITIVE_INFINITY, 80);

    expect(() => decodeEmbedding(withNaN.toString('base64'))).toThrow(
      FaceAnalysisInvalidResponseError,
    );
    expect(() => decodeEmbedding(withInf.toString('base64'))).toThrow(
      FaceAnalysisInvalidResponseError,
    );
  });

  it.each([
    ['todo ceros (norma 0)', 0],
    ['norma 2', 2],
    ['norma 0,9', 0.9],
  ])('rechaza un vector no normalizado: %s', (_name, factor) => {
    const bytes = Buffer.from(unitEmbedding());
    for (let i = 0; i < 512; i++) {
      bytes.writeFloatLE(bytes.readFloatLE(i * 4) * factor, i * 4);
    }
    expect(() => decodeEmbedding(bytes.toString('base64'))).toThrow(
      FaceAnalysisInvalidResponseError,
    );
  });

  it.each([
    ['no es texto', 123],
    ['vacío', ''],
    ['con caracteres fuera del alfabeto', '!!!!'.repeat(683)],
    ['sin relleno válido', 'A'.repeat(2731)],
    ['enorme (no se decodifica)', 'A'.repeat(5_000_000)],
  ])('rechaza base64 %s', (_name, value) => {
    expect(() => decodeEmbedding(value)).toThrow(
      FaceAnalysisInvalidResponseError,
    );
  });
});

describe('decodeAlignedJpeg', () => {
  it('acepta un JPEG pequeño', () => {
    expect(decodeAlignedJpeg(fakeJpeg(900).toString('base64'))).toHaveLength(
      900,
    );
  });

  it('acepta exactamente el tope de 64 KB', () => {
    expect(
      decodeAlignedJpeg(fakeJpeg(64 * 1024).toString('base64')),
    ).toHaveLength(64 * 1024);
  });

  it('rechaza más de 64 KB', () => {
    expect(() =>
      decodeAlignedJpeg(fakeJpeg(64 * 1024 + 1).toString('base64')),
    ).toThrow(FaceAnalysisInvalidResponseError);
  });

  it('rechaza lo que no tiene firma JPEG (PNG, texto, HTML)', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const bytes of [png, Buffer.from('<html></html>'), Buffer.alloc(20)]) {
      expect(() => decodeAlignedJpeg(bytes.toString('base64'))).toThrow(
        FaceAnalysisInvalidResponseError,
      );
    }
  });

  it('el mensaje de error nunca repite el contenido recibido', () => {
    const secret = 'SECRETO-DE-PRUEBA';
    try {
      decodeAlignedJpeg(Buffer.from(secret).toString('base64'));
      throw new Error('debía lanzar');
    } catch (error) {
      expect((error as Error).message).not.toContain(secret);
      expect((error as Error).message).not.toContain(
        Buffer.from(secret).toString('base64'),
      );
    }
  });
});
