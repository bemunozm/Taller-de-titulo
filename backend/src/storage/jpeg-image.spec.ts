import { BadRequestException } from '@nestjs/common';
import {
  MAX_IMAGE_B64_LENGTH,
  decodeJpegBase64,
  decodeOptionalJpegBase64,
  hasJpegSignature,
  isJpegBase64,
} from './jpeg-image';

const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const JPEG_B64 = JPEG.toString('base64');

describe('imágenes de la ingesta (ingest.imageRules)', () => {
  it('acepta un JPEG en base64 sin prefijo y lo decodifica', () => {
    expect(JPEG_B64.startsWith('/9j/')).toBe(true);
    expect(isJpegBase64(JPEG_B64)).toBe(true);
    expect(decodeJpegBase64(JPEG_B64, 'x')).toEqual(JPEG);
  });

  it('rechaza el prefijo data:, otros formatos y valores no string', () => {
    expect(isJpegBase64(`data:image/jpeg;base64,${JPEG_B64}`)).toBe(false);
    expect(isJpegBase64(Buffer.from('PNGDATA!!!!').toString('base64'))).toBe(
      false,
    );
    expect(isJpegBase64(123)).toBe(false);
    expect(isJpegBase64('/9j/abc')).toBe(false); // largo no múltiplo de 4
    expect(isJpegBase64('/9j/@@@@')).toBe(false); // alfabeto
  });

  it('el tope es de 3.000.000 caracteres', () => {
    expect(MAX_IMAGE_B64_LENGTH).toBe(3_000_000);
    const atLimit = '/9j/' + 'A'.repeat(MAX_IMAGE_B64_LENGTH - 4);
    const over = '/9j/' + 'A'.repeat(MAX_IMAGE_B64_LENGTH);
    expect(isJpegBase64(atLimit)).toBe(true);
    expect(isJpegBase64(over)).toBe(false);
  });

  it('decodeJpegBase64 responde 400 sin repetir el contenido recibido', () => {
    let caught: unknown;
    try {
      decodeJpegBase64('secreto-no-jpeg', 'meta.snapshot_jpeg_b64');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BadRequestException);
    expect(
      JSON.stringify((caught as BadRequestException).getResponse()),
    ).not.toContain('secreto-no-jpeg');
  });

  it('el tope se comprueba ANTES de la regex (sin ReDoS con entradas enormes)', () => {
    const huge = '/9j/' + 'A'.repeat(5_000_000) + '!';
    const started = Date.now();
    expect(isJpegBase64(huge)).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('opcional: ausente/null/vacío = sin imagen; cualquier otro valor se valida', () => {
    expect(decodeOptionalJpegBase64(undefined, 'x')).toBeUndefined();
    expect(decodeOptionalJpegBase64(null, 'x')).toBeUndefined();
    expect(decodeOptionalJpegBase64('', 'x')).toBeUndefined();
    expect(() => decodeOptionalJpegBase64('no', 'x')).toThrow(
      BadRequestException,
    );
  });

  it('la firma de JPEG exige FF D8 FF', () => {
    expect(hasJpegSignature(JPEG)).toBe(true);
    expect(hasJpegSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(hasJpegSignature(Buffer.alloc(2))).toBe(false);
  });
});
