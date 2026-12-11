/**
 * Sub-stream de una cámara para el modo reposo del worker LPR.
 *
 * Con `WORKERS_READ_FROM_MEDIAMTX=true` los workers de visión leen del
 * MediaMTX del VPS, no de la Raspberry. El worker LPR en modo reposo mira un
 * sub-stream liviano y solo decodifica el HD con movimiento; antes lo
 * derivaba él mismo de la URL de origen (`lpr/utils/rest_mode.py`,
 * `derive_substream_url`). Como ahora solo ve la URL del MediaMTX central, el
 * backend registra el sub-stream como un SEGUNDO path (el "compañero") y se
 * lo manda explícito.
 *
 * El mismo path compañero sirve además a la vista previa de la app
 * (`CAMERAS_PREVIEW_SUB_STREAM`): el mosaico pide el sub-stream por WHEP y la
 * calidad HD solo se pide al abrir una cámara sola. Por eso la pregunta
 * "¿esta cámara debe tener path compañero?" vive acá, en UNA función
 * (`companionSubSource`), que usan el registro, el resync, `hasSubStream`, el
 * forward WHEP y el hook de auth.
 */
import { isWorkersReadFromMediamtxEnabled } from '../mediamtx/mediamtx-credentials';
import { pointsAtOwnMediamtx } from './camera-source-url';
import { isMediamtxRegistrationEnabled } from './mediamtx-registration.util';

/** Sufijo del último segmento del path que marca un stream HD. */
const HD_SUFFIX = '-hd';

/**
 * Sufijo del path compañero en MediaMTX: `<mount>__sub`.
 *
 * No puede chocar con el mount de otra cámara: `mountPath` sale de
 * `CamerasService.slugify` (solo `[a-z0-9-]`; el fallback sin nombre es un
 * UUID, que tampoco lleva `_`), y el DTO no deja fijarlo a mano. `_` es un
 * carácter válido en un nombre de path de MediaMTX.
 */
export const SUB_PATH_SUFFIX = '__sub';

/** Path compañero (sub-stream) de un mount. */
export function subMountOf(mount: string): string {
  return `${mount}${SUB_PATH_SUFFIX}`;
}

/**
 * Si `path` es un path compañero (`<mount>__sub`), devuelve el mount base;
 * si no, `null`.
 */
export function baseMountOfSub(path: string): string | null {
  if (!path.endsWith(SUB_PATH_SUFFIX)) {
    return null;
  }
  const base = path.slice(0, -SUB_PATH_SUFFIX.length);
  return base.length > 0 ? base : null;
}

/**
 * `rtsp://u:p@relay:8554/porton-hd` -> `rtsp://u:p@relay:8554/porton`.
 *
 * Misma regla que `derive_substream_url` de lpr: solo se toca el ÚLTIMO
 * segmento del path y solo si termina en `-hd` (sin distinguir mayúsculas);
 * las credenciales y el host quedan byte a byte como estaban (por eso no se
 * pasa por `new URL`, que las reserializa). `null` si no hay sub-stream
 * derivable.
 */
export function deriveSubstreamUrl(
  url: string | null | undefined,
): string | null {
  if (typeof url !== 'string' || url.length === 0) {
    return null;
  }
  const schemeEnd = url.indexOf('://');
  if (schemeEnd <= 0) {
    return null;
  }
  const authorityStart = schemeEnd + 3;
  const afterAuthority = url.slice(authorityStart);
  const authorityLength = afterAuthority.search(/[/?#]/);
  if (authorityLength === 0) {
    return null; // sin host
  }
  const authorityEnd =
    authorityLength === -1 ? url.length : authorityStart + authorityLength;
  if (authorityEnd === url.length) {
    return null; // sin path
  }

  const rest = url.slice(authorityEnd);
  const suffixStart = rest.search(/[?#]/);
  const path = suffixStart === -1 ? rest : rest.slice(0, suffixStart);
  const tail = suffixStart === -1 ? '' : rest.slice(suffixStart);

  const trailing = path.endsWith('/') ? '/' : '';
  const core = trailing ? path.slice(0, -1) : path;
  const lastSlash = core.lastIndexOf('/');
  const head = lastSlash === -1 ? '' : core.slice(0, lastSlash);
  const last = core.slice(lastSlash + 1);
  if (!last.toLowerCase().endsWith(HD_SUFFIX)) {
    return null;
  }
  const base = last.slice(0, -HD_SUFFIX.length);
  if (base.length === 0) {
    return null;
  }
  return `${url.slice(0, authorityEnd)}${head}/${base}${trailing}${tail}`;
}

/**
 * ¿Está encendida la vista previa en sub-stream (`CAMERAS_PREVIEW_SUB_STREAM`,
 * default `true`)? Solo tiene efecto con `CAMERAS_REGISTER_IN_MEDIAMTX=true`:
 * sin registro automático nadie crea el path compañero, así que la función
 * queda inerte (no es un error de arranque).
 */
export function isPreviewSubStreamEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isMediamtxRegistrationEnabled(env)) {
    return false;
  }
  const raw = (env.CAMERAS_PREVIEW_SUB_STREAM ?? '').trim().toLowerCase();
  return raw !== 'false';
}

/** Lo único de la cámara que decide si tiene path compañero. */
export interface CompanionCamera {
  active: boolean;
  enableLpr: boolean;
}

/**
 * Fuente del path compañero (`<mount>__sub`) que esta cámara DEBE tener, o
 * `null` si no debe tener ninguno. Criterio único:
 *  - el registro automático en MediaMTX está activo;
 *  - la cámara está ACTIVA;
 *  - lo pide la vista previa (`CAMERAS_PREVIEW_SUB_STREAM`) o el LPR (con
 *    `WORKERS_READ_FROM_MEDIAMTX` y `enableLpr`): apagar la vista previa no le
 *    quita su sub al LPR;
 *  - su origen tiene un sub-stream derivable y este no apunta al propio
 *    MediaMTX (un origen guardado antes de esa regla no se registra como sub).
 */
export function companionSubSource(
  camera: CompanionCamera,
  sourceUrl: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!isMediamtxRegistrationEnabled(env) || !camera.active) {
    return null;
  }
  const wanted =
    isPreviewSubStreamEnabled(env) ||
    (isWorkersReadFromMediamtxEnabled(env) && camera.enableLpr);
  if (!wanted) {
    return null;
  }
  const derived = deriveSubstreamUrl(sourceUrl);
  return derived !== null && !pointsAtOwnMediamtx(derived, env)
    ? derived
    : null;
}

/**
 * Fuente del sub-stream que la VISTA PREVIA puede pedir (`hasSubStream`, WHEP
 * `quality: 'sub'`, hook de auth del backend), o `null`. Es
 * `companionSubSource` con la vista previa encendida: un compañero que existe
 * solo por el LPR no se ofrece a la app.
 */
export function previewSubSource(
  camera: CompanionCamera,
  sourceUrl: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return isPreviewSubStreamEnabled(env)
    ? companionSubSource(camera, sourceUrl, env)
    : null;
}
