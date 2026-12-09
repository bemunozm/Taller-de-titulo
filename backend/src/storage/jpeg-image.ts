import { BadRequestException } from '@nestjs/common';

/**
 * Reglas de las imágenes que envía el worker (contrato
 * `contracts/media-storage.json` -> `ingest.imageRules`): JPEG en base64 sin
 * prefijo `data:` (empieza con `/9j/`), hasta 3.000.000 caracteres por
 * imagen. Una imagen inválida o sobre el tope se rechaza con 400.
 */
export const MAX_IMAGE_B64_LENGTH = 3_000_000;

/** Base64 estándar de un JPEG (`FFD8FF` = `/9j/`), sin prefijo `data:`. */
const JPEG_BASE64 = /^\/9j\/[A-Za-z0-9+/]*={0,2}$/;

/**
 * ¿`value` es un JPEG en base64 sin prefijo? Valida el alfabeto, el relleno,
 * que el largo sea múltiplo de 4 y el tope. Solo regex de recorrido lineal
 * (sin retroceso) y el largo se acota ANTES: no hay ReDoS posible.
 */
export function isJpegBase64(
  value: unknown,
  maxLength: number = MAX_IMAGE_B64_LENGTH,
): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLength &&
    value.length % 4 === 0 &&
    JPEG_BASE64.test(value)
  );
}

/** Firma de un JPEG: SOI (FF D8) seguido de un marcador (FF). */
export function hasJpegSignature(bytes: Buffer): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

/**
 * Decodifica un JPEG en base64 ya validado. Lanza 400 si no cumple las reglas
 * (el mensaje nombra el campo, nunca repite el contenido recibido).
 */
export function decodeJpegBase64(
  value: unknown,
  field: string,
  maxLength: number = MAX_IMAGE_B64_LENGTH,
): Buffer {
  if (!isJpegBase64(value, maxLength)) {
    throw new BadRequestException(
      `${field} debe ser un JPEG en base64 sin prefijo data: (máx. ${maxLength} caracteres)`,
    );
  }
  const bytes = Buffer.from(value, 'base64');
  if (!hasJpegSignature(bytes)) {
    throw new BadRequestException(`${field} no es un JPEG válido`);
  }
  return bytes;
}

/**
 * Como `decodeJpegBase64`, pero `undefined`/`null`/"" = sin imagen (se
 * devuelve `undefined`); cualquier otro valor se valida.
 */
export function decodeOptionalJpegBase64(
  value: unknown,
  field: string,
  maxLength: number = MAX_IMAGE_B64_LENGTH,
): Buffer | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return decodeJpegBase64(value, field, maxLength);
}
