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
 */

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
