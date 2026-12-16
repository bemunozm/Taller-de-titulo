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

/** Marcadores SOF (inicio de cuadro): llevan el alto y el ancho. */
function isStartOfFrame(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 && // DHT
    marker !== 0xc8 && // JPG (reservado)
    marker !== 0xcc // DAC
  );
}

/**
 * Ancho y alto de un JPEG leyendo SOLO sus cabeceras (recorrido de segmentos,
 * sin decodificar píxeles). `null` si no es un JPEG bien formado: sin SOI, con
 * un segmento que se sale del archivo, sin cuadro (SOF) antes de los datos
 * (SOS) o sin el marcador final EOI (`FF D9`). Cada vuelta avanza al menos 2
 * bytes: termina siempre.
 */
export function readJpegDimensions(
  bytes: Buffer,
): { width: number; height: number } | null {
  if (!hasJpegSignature(bytes)) return null;
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return null;
  }
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      // Relleno entre segmentos.
      offset += 1;
      continue;
    }
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      // Marcadores sin largo.
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    if (isStartOfFrame(marker)) {
      if (length < 8) return null;
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (marker === 0xda) return null; // datos antes de un SOF
    offset += 2 + length;
  }
  return null;
}
