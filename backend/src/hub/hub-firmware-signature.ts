import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/**
 * Firma de los binarios OTA de los módulos ESP32. Contrato fijado con el
 * firmware:
 *  - Junto a `gate-module-X.Y.Z.bin` vive `gate-module-X.Y.Z.bin.sig`: UNA
 *    línea con el base64 estándar de una firma ECDSA P-256 en DER.
 *  - Mensaje firmado (ASCII, sin salto final):
 *    `vigilia-gate-ota-v1\n<version>\n<sha256 hex minúsculas>`; firma ECDSA
 *    con SHA-256.
 *  - La clave privada NUNCA está en el servidor: el backend solo conoce las
 *    claves públicas (`HUB_FIRMWARE_PUBLIC_KEYS`) para no mandar al módulo un
 *    OTA que va a rechazar. El módulo es quien decide.
 */

/** Env opcional: claves públicas P-256 (hex, punto sin comprimir) separadas por comas. */
export const HUB_FIRMWARE_PUBLIC_KEYS_ENV = 'HUB_FIRMWARE_PUBLIC_KEYS';

/** Prefijo del mensaje firmado (versionado del formato). */
export const HUB_OTA_SIGNING_PREFIX = 'vigilia-gate-ota-v1';

/** Largo máximo de una firma ECDSA P-256 en DER. */
export const HUB_OTA_SIGNATURE_MAX_DER_BYTES = 72;

/** Largo mínimo plausible (SEQUENCE de dos INTEGER de 1 byte). */
const SIGNATURE_MIN_DER_BYTES = 8;

/** Tope de lectura del archivo `.sig` (una línea corta). */
export const HUB_OTA_SIGNATURE_FILE_MAX_BYTES = 1024;

/** Punto sin comprimir de P-256: `04` + X (32 B) + Y (32 B), en hex. */
const PUBLIC_KEY_HEX = /^04[0-9a-fA-F]{128}$/;

const BASE64_STANDARD = /^[A-Za-z0-9+/]+={0,2}$/;

/** Mensaje que firma el fabricante del firmware. */
export function buildOtaSigningMessage(
  version: string,
  sha256: string,
): Buffer {
  return Buffer.from(
    `${HUB_OTA_SIGNING_PREFIX}\n${version}\n${sha256.toLowerCase()}`,
    'ascii',
  );
}

/**
 * Valida el contenido de un `.sig`: una línea de base64 estándar cuyo
 * contenido decodificado parece un DER de ECDSA P-256 (SEQUENCE con largo
 * coherente, ≤ 72 bytes).
 *
 * @returns la firma normalizada (base64 sin espacios) o `null` si no es válida.
 */
export function parseOtaSignature(raw: string): string | null {
  const line = raw.trim();
  if (
    line.length === 0 ||
    /[\r\n]/.test(line) ||
    line.length % 4 !== 0 ||
    !BASE64_STANDARD.test(line)
  ) {
    return null;
  }
  const der = Buffer.from(line, 'base64');
  if (
    der.length < SIGNATURE_MIN_DER_BYTES ||
    der.length > HUB_OTA_SIGNATURE_MAX_DER_BYTES ||
    der.toString('base64') !== line
  ) {
    return null;
  }
  // SEQUENCE (0x30) con largo corto que cubre el resto del buffer.
  if (der[0] !== 0x30 || der[1] !== der.length - 2) {
    return null;
  }
  return line;
}

/** Motivo por el que `raw` no es una lista válida de claves públicas, o `null` si lo es. */
export function firmwarePublicKeysIssue(raw: string): string | null {
  const items = raw.split(',').map((item) => item.trim());
  if (items.some((item) => item.length === 0)) {
    return 'tiene un elemento vacío (revisa las comas)';
  }
  const invalid = items.findIndex((item) => !PUBLIC_KEY_HEX.test(item));
  if (invalid >= 0) {
    return `el elemento ${invalid + 1} debe ser una clave pública P-256 en hex de 130 caracteres (punto sin comprimir, empieza con 04)`;
  }
  try {
    items.forEach(publicKeyFromHex);
  } catch {
    return 'contiene un punto que no está en la curva P-256';
  }
  return null;
}

/**
 * Claves públicas configuradas.
 *
 * @throws Error si alguna no es válida (la validación de entorno lo impide al arrancar).
 */
export function parseFirmwarePublicKeys(raw: string | undefined): KeyObject[] {
  if (raw === undefined || raw.trim() === '') {
    return [];
  }
  return raw.split(',').map((item) => publicKeyFromHex(item.trim()));
}

function publicKeyFromHex(hex: string): KeyObject {
  const bytes = Buffer.from(hex, 'hex');
  return createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: bytes.subarray(1, 33).toString('base64url'),
      y: bytes.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
}

/** ¿La firma (base64 DER) del manifiesto de esa versión verifica contra alguna clave? */
export function verifyOtaSignature(
  keys: readonly KeyObject[],
  version: string,
  sha256: string,
  signatureBase64: string,
): boolean {
  const message = buildOtaSigningMessage(version, sha256);
  const signature = Buffer.from(signatureBase64, 'base64');
  return keys.some((key) => {
    try {
      return verify('sha256', message, { key, dsaEncoding: 'der' }, signature);
    } catch {
      return false;
    }
  });
}
