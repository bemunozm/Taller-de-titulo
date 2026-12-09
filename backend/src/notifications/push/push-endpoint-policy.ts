import { BadRequestException } from '@nestjs/common';
import { PUSH_ENDPOINT_MAX_LENGTH } from '../entities/push-device.entity';

/**
 * El endpoint de una suscripción lo manda el cliente y el SERVIDOR le hace un
 * POST: sin control sería una vía de SSRF (hacer que el backend le pegue a un
 * destino interno o arbitrario). Solo se aceptan los servicios de push de los
 * navegadores conocidos, por https y sin credenciales ni puerto raro.
 *
 *  - FCM (Chrome, Edge, Samsung Internet, Opera, Brave...): `fcm.googleapis.com`.
 *  - Mozilla (Firefox): `*.push.services.mozilla.com`.
 *  - Apple (Safari y web apps de iOS/macOS): `web.push.apple.com`,
 *    `*.push.apple.com`.
 *  - Windows (WNS, Edge heredado): `*.notify.windows.com`.
 */
const EXACT_HOSTS: ReadonlySet<string> = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);

const HOST_SUFFIXES: readonly string[] = [
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
];

/**
 * Barra invertida, espacios y caracteres de control (0x00-0x1F, 0x7F): los
 * parsers de URL (WHATWG y el heredado de Node) discrepan con ellos.
 */
function hasForbiddenChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
}

const INVALID_ENDPOINT = 'El endpoint de la suscripción no es válido';

export function isAllowedPushHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (EXACT_HOSTS.has(host)) {
    return true;
  }
  return HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
}

/**
 * Valida el endpoint y devuelve su forma normalizada (la que se guarda y a la
 * que se envía). 400 si no es https, trae credenciales, usa otro puerto, no
 * es un host de push conocido o es demasiado largo.
 */
export function normalizePushEndpoint(raw: string): string {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > PUSH_ENDPOINT_MAX_LENGTH ||
    hasForbiddenChars(raw)
  ) {
    throw new BadRequestException(INVALID_ENDPOINT);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new BadRequestException(INVALID_ENDPOINT);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    parsed.hash !== ''
  ) {
    throw new BadRequestException(INVALID_ENDPOINT);
  }
  if (!isAllowedPushHost(parsed.hostname)) {
    throw new BadRequestException(
      'El endpoint no pertenece a un servicio de avisos de navegador conocido',
    );
  }
  const normalized = parsed.href;
  if (normalized.length > PUSH_ENDPOINT_MAX_LENGTH) {
    throw new BadRequestException(INVALID_ENDPOINT);
  }
  return normalized;
}

/** Clave pública del navegador (P-256 sin comprimir, 65 bytes en base64url). */
export const P256DH_PATTERN = /^[A-Za-z0-9_-]{86,88}$/;
/** Secreto de autenticación (16 bytes en base64url). */
export const AUTH_SECRET_PATTERN = /^[A-Za-z0-9_-]{22,24}$/;
