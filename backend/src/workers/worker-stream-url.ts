import { deriveSubstreamUrl, subMountOf } from '../cameras/camera-sub-stream';
import {
  isWorkersReadFromMediamtxEnabled,
  MEDIAMTX_VISION_USER,
  readMediamtxRtspUrl,
  readMediamtxVisionSecret,
  visionPathPassword,
} from '../mediamtx/mediamtx-credentials';

/** URLs que se le entregan a un worker de visión (lpr). */
export interface WorkerStreamUrls {
  /** Stream principal (HD). Vacío si la cámara no tiene fuente. */
  rtspUrl: string;
  /** Sub-stream explícito (solo modo reposo del LPR); ausente si no aplica. */
  subRtspUrl?: string;
}

export interface WorkerStreamInput {
  /** Id de la cámara: la contraseña de lectura va atada a él (los mounts se reutilizan). */
  cameraId: string;
  /** URL de origen descifrada (`null` si la cámara no tiene fuente). */
  sourceUrl: string | null;
  /** Mount de la cámara en MediaMTX (`mountPath` o, sin él, el id). */
  mount: string;
  /** El worker es el del LPR (el Guardián nunca recibe sub-stream). */
  withSubStream: boolean;
}

/** URL RTSP de lectura del MediaMTX central para un path, con las credenciales del lector de visión. */
function mediamtxReadUrl(
  cameraId: string,
  path: string,
  secret: string,
  env: NodeJS.ProcessEnv,
): string {
  const base = readMediamtxRtspUrl(env);
  const schemeEnd = base.indexOf('://') + 3;
  // Contraseña derivada del PATH (nunca el secreto maestro): abre solo este path.
  // Es hex, así que el encodeURIComponent es un no-op (defensa).
  const credentials = `${MEDIAMTX_VISION_USER}:${encodeURIComponent(visionPathPassword(secret, cameraId, path))}`;
  return `${base.slice(0, schemeEnd)}${credentials}@${base.slice(schemeEnd)}/${encodeURIComponent(path)}`;
}

/**
 * ÚNICO lugar donde se decide qué URL ve un worker de visión.
 *
 *  - `WORKERS_READ_FROM_MEDIAMTX` apagado: la URL de origen descifrada
 *    (comportamiento histórico), sin sub-stream.
 *  - Encendido: `rtsp://vigilia-vision:<HMAC(secreto, path)>@<MEDIAMTX_RTSP_URL>/<mount>`
 *    y, para el LPR con un sub-stream derivable de la fuente, el mismo para el
 *    path compañero (`<mount>__sub`, que el backend registra en MediaMTX).
 *    NUNCA cae a la URL de origen: sin `MEDIAMTX_VISION_SECRET` lanza (el
 *    arranque ya lo exige; esto es defensa en profundidad).
 *
 * Una cámara sin fuente devuelve `rtspUrl: ''` en ambos modos: no hay path
 * registrado al que apuntar.
 */
export function resolveWorkerStreamUrls(
  input: WorkerStreamInput,
  env: NodeJS.ProcessEnv = process.env,
): WorkerStreamUrls {
  if (!isWorkersReadFromMediamtxEnabled(env)) {
    return { rtspUrl: input.sourceUrl ?? '' };
  }
  if (!input.sourceUrl) {
    return { rtspUrl: '' };
  }
  const secret = readMediamtxVisionSecret(env);
  if (!secret) {
    throw new Error(
      'WORKERS_READ_FROM_MEDIAMTX=true requiere MEDIAMTX_VISION_SECRET',
    );
  }
  const urls: WorkerStreamUrls = {
    rtspUrl: mediamtxReadUrl(input.cameraId, input.mount, secret, env),
  };
  if (input.withSubStream && deriveSubstreamUrl(input.sourceUrl) !== null) {
    urls.subRtspUrl = mediamtxReadUrl(
      input.cameraId,
      subMountOf(input.mount),
      secret,
      env,
    );
  }
  return urls;
}
