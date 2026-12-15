import { ValidateBy, type ValidationOptions } from 'class-validator';
import {
  isLoopbackHost,
  normalizeIp,
  parseMediamtxAuthAllowedIps,
} from '../config/env.validation';
import {
  isWorkersReadFromMediamtxEnabled,
  MEDIAMTX_VISION_USER,
  readMediamtxRtspUrl,
} from '../mediamtx/mediamtx-credentials';

/**
 * Fase 4 · P6.M (cyber, corrección): esquemas aceptados para la URL de origen
 * de una cámara. MediaMTX acepta muchas fuentes (`udp+mpegts://0.0.0.0:...`
 * abre un listener en todas las interfaces, `unix+rtp://`, `whep://`,
 * `publisher`, ...); una cámara de Vigilia es siempre RTSP(S).
 */
export const ALLOWED_CAMERA_SOURCE_PROTOCOLS: readonly string[] = [
  'rtsp:',
  'rtsps:',
];

/**
 * Patrón: `rtsp://` o `rtsps://` + algo, sin espacios ni `"`, `'`, `<`, `>`
 * sin codificar.
 *
 * Fase 4 · P7.L (pendiente de P6.M): la redacción de la URL en los logs (y en
 * los errores que MediaMTX repite) corta en esos caracteres; una clave con
 * `"` o `>` dejaba su cola en el log. Una clave que los necesite se escribe
 * con codificación de URL (`%22`, `%27`, `%3C`, `%3E`, `%20`).
 */
export const CAMERA_SOURCE_URL_PATTERN = /^rtsps?:\/\/[^\s"'<>]+$/i;

/** Mensaje (sin citar la URL) cuando el origen apunta al MediaMTX central. */
export const CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE =
  'La URL de la fuente no puede apuntar al servidor de video de Vigilia (MediaMTX) ni usar el usuario interno de lectura; usa la URL de la cámara o de su relay';

/**
 * Host en forma comparable: sin corchetes IPv6, en minúsculas, sin el punto
 * final de un FQDN (`mediamtx.`) y con la IPv6 mapeada de una IPv4 en su forma
 * IPv4 (`[::ffff:127.0.0.1]` llega de `new URL` como `::ffff:7f00:1`).
 */
function bareHost(hostname: string): string {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped) {
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return host;
}

/** Loopback en cualquiera de sus formas, o "esta máquina" (`0.0.0.0`, `::`). */
function isSelfAddress(host: string): boolean {
  return isLoopbackHost(host) || host === '0.0.0.0' || host === '::';
}

/** IPs del contenedor de MediaMTX (`MEDIAMTX_AUTH_ALLOWED_IPS`, la que llama al hook). */
function ownMediamtxIps(env: NodeJS.ProcessEnv): ReadonlySet<string> {
  try {
    return parseMediamtxAuthAllowedIps(env.MEDIAMTX_AUTH_ALLOWED_IPS);
  } catch {
    return new Set<string>();
  }
}

/** Puerto efectivo de una URL RTSP(S) (default 554 / 322). */
function effectivePort(url: URL): string {
  if (url.port !== '') return url.port;
  return url.protocol.toLowerCase() === 'rtsps:' ? '322' : '554';
}

/**
 * ¿El origen apunta al propio MediaMTX de Vigilia? Dos señales:
 *  - el usuario es `vigilia-vision` (el lector interno): una cámara con ese
 *    usuario hace que MediaMTX se lea a sí mismo con credenciales de visión
 *    (siempre, tenga el interruptor que tenga);
 *  - con `WORKERS_READ_FROM_MEDIAMTX` encendido, el MISMO puerto RTSP de
 *    `MEDIAMTX_RTSP_URL` y un host que sea el suyo (sin distinguir mayúsculas
 *    ni el punto final de un FQDN), la IP de su contenedor
 *    (`MEDIAMTX_AUTH_ALLOWED_IPS`), cualquier loopback (127.0.0.0/8, `::1`,
 *    `localhost`, su forma IPv4 mapeada) o `0.0.0.0` / `::`. Sin el
 *    interruptor no se compara el host: no hay lectores internos que abusar y
 *    un entorno de desarrollo puede tener un MediaMTX local como fuente.
 * No bloquea redes privadas en general.
 *
 * Es una defensa ADICIONAL, no el control: hay formas de nombrar el mismo
 * destino que una comparación de texto no ve (un DNS que resuelva a MediaMTX,
 * una IPv4 en decimal). El control real son la contraseña por cámara y path
 * (`visionPathPassword`) y la IP del lector (`MEDIAMTX_VISION_ALLOWED_IPS`).
 */
export function pointsAtOwnMediamtx(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  let user = url.username;
  try {
    user = decodeURIComponent(user);
  } catch {
    // usuario con %XX inválido: se compara tal cual
  }
  if (user.toLowerCase() === MEDIAMTX_VISION_USER) {
    return true;
  }
  if (!isWorkersReadFromMediamtxEnabled(env)) {
    return false;
  }
  let own: URL;
  try {
    own = new URL(readMediamtxRtspUrl(env));
  } catch {
    return false;
  }
  if (effectivePort(url) !== effectivePort(own)) {
    return false;
  }
  const host = bareHost(url.hostname);
  if (host === bareHost(own.hostname) || isSelfAddress(host)) {
    return true;
  }
  const ip = normalizeIp(host);
  return ip !== null && ownMediamtxIps(env).has(ip);
}

/** ¿`value` es una URL `rtsp://` o `rtsps://` con host, que no apunta al MediaMTX propio? */
export function isAllowedCameraSourceUrl(value: string): boolean {
  if (!CAMERA_SOURCE_URL_PATTERN.test(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      ALLOWED_CAMERA_SOURCE_PROTOCOLS.includes(url.protocol.toLowerCase()) &&
      url.hostname.length > 0 &&
      !pointsAtOwnMediamtx(value)
    );
  } catch {
    return false;
  }
}

/** Decorador de class-validator: la URL de la fuente debe ser `rtsp://` o `rtsps://`. */
export function IsCameraSourceUrl(
  options?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isCameraSourceUrl',
      validator: {
        validate: (value: unknown): boolean =>
          typeof value === 'string' && isAllowedCameraSourceUrl(value),
        defaultMessage: (args): string =>
          typeof args?.value === 'string' &&
          CAMERA_SOURCE_URL_PATTERN.test(args.value) &&
          pointsAtOwnMediamtx(args.value)
            ? CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE
            : 'La URL de la fuente debe ser rtsp:// o rtsps:// con un host',
      },
    },
    options,
  );
}
