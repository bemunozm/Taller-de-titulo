import type { ProfilePictureExtension } from '../../storage/object-keys';

/** Tipo real de una imagen según su firma de bytes. */
export interface DetectedImageType {
  extension: ProfilePictureExtension;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/**
 * Detecta JPEG (FF D8 FF), PNG (89 50 4E 47 0D 0A 1A 0A) o WebP (`RIFF` +
 * 4 bytes de largo + `WEBP`) por sus primeros bytes. Cualquier otra cosa
 * (SVG, HTML, GIF...) devuelve `null`: el mimetype que declara el cliente
 * no es confiable.
 */
export function detectImageType(bytes: Buffer): DetectedImageType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  return null;
}

/** ¿El mimetype declarado por el cliente coincide con el tipo real? */
export function declaredMimeMatches(
  declared: string,
  actual: DetectedImageType,
): boolean {
  const normalized = declared === 'image/jpg' ? 'image/jpeg' : declared;
  return normalized === actual.contentType;
}
