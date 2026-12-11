import { createHash, createHmac, timingSafeEqual } from 'crypto';

/**
 * Fase 4 · P6.M (D14): credencial compartida backend <-> MediaMTX.
 *
 * MediaMTX corre con `authMethod: http` (mediamtx/mediamtx.yml) y le pregunta
 * al backend (`POST /api/v1/internal/mediamtx/auth`) por cada lectura. El
 * forward WHEP del backend (`StreamsService`) se identifica con HTTP Basic
 * `vigilia-backend:<MEDIAMTX_AUTH_SECRET>`; MediaMTX reenvía esos valores como
 * `user`/`password` en el JSON de autorización. El secreto vive SOLO en el
 * env del backend: el `.yml` no tiene credenciales.
 */

/** Usuario Basic que el backend manda a MediaMTX (el secreto va como contraseña). */
export const MEDIAMTX_AUTH_USER = 'vigilia-backend';

/** `MEDIAMTX_AUTH_SECRET` recortado, o `null` si falta o está en blanco. */
export function readMediamtxAuthSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = env.MEDIAMTX_AUTH_SECRET?.trim() ?? '';
  return value === '' ? null : value;
}

/**
 * Usuario con el que los workers de visión (lpr) leen por RTSP del MediaMTX
 * central (`WORKERS_READ_FROM_MEDIAMTX=true`). Solo puede LEER por RTSP; su
 * secreto (`MEDIAMTX_VISION_SECRET`) es distinto del del backend.
 */
export const MEDIAMTX_VISION_USER = 'vigilia-vision';

/**
 * Contraseña del lector de visión PARA UNA CÁMARA Y UN PATH:
 * `HMAC-SHA256(MEDIAMTX_VISION_SECRET, "<cameraId>:<path>")` en hex minúscula (64
 * caracteres, seguros en una URL). `path` es exactamente el path de MediaMTX que
 * se lee (el mount o `<mount>__sub`, cada uno con su propio valor).
 *
 * Incluye el id de la cámara (un UUID que no se recicla) porque los mounts sí se
 * reutilizan en el tiempo: sin él, la contraseña anotada de un mount borrado o
 * renombrado valdría para la cámara de otro condominio que reciba ese mismo mount.
 *
 * El secreto maestro nunca sale del backend: a lpr y a `/workers/cameras/:id/source`
 * solo llega esta derivada, que abre UN path de UNA cámara. Lo usan, con la misma
 * función, quien arma la URL (`worker-stream-url.ts`) y el hook de auth.
 */
export function visionPathPassword(
  secret: string,
  cameraId: string,
  path: string,
): string {
  return createHmac('sha256', secret)
    .update(`${cameraId}:${path}`, 'utf8')
    .digest('hex');
}

/** Valor por defecto de `MEDIAMTX_RTSP_URL` (desarrollo: MediaMTX en loopback). */
export const DEFAULT_MEDIAMTX_RTSP_URL = 'rtsp://127.0.0.1:8554';

/** ¿Los workers leen del MediaMTX central? (`WORKERS_READ_FROM_MEDIAMTX`, default no). */
export function isWorkersReadFromMediamtxEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (env.WORKERS_READ_FROM_MEDIAMTX ?? '').trim().toLowerCase() === 'true';
}

/** `MEDIAMTX_VISION_SECRET` recortado, o `null` si falta o está en blanco. */
export function readMediamtxVisionSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = env.MEDIAMTX_VISION_SECRET?.trim() ?? '';
  return value === '' ? null : value;
}

/** `MEDIAMTX_RTSP_URL` (`rtsp://host[:puerto]`, sin barra final) o el default. */
export function readMediamtxRtspUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env.MEDIAMTX_RTSP_URL?.trim() ?? '';
  return (value === '' ? DEFAULT_MEDIAMTX_RTSP_URL : value).replace(/\/+$/, '');
}

/** Valor del header `Authorization` del forward WHEP. */
export function mediamtxBasicAuthorization(secret: string): string {
  const token = Buffer.from(`${MEDIAMTX_AUTH_USER}:${secret}`, 'utf8').toString(
    'base64',
  );
  return `Basic ${token}`;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Compara un secreto recibido con el esperado en tiempo constante. Se comparan
 * los SHA-256 (32 bytes siempre) para que `timingSafeEqual` no lance ni
 * filtre el largo del secreto esperado.
 */
export function secretsMatch(provided: string, expected: string): boolean {
  return timingSafeEqual(sha256(provided), sha256(expected));
}
