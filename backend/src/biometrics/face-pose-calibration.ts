/**
 * Calibración de la guía de ángulo: el navegador mide yaw/pitch con su propio
 * detector y los manda (opcionales) junto a la foto; el servidor los deja en UNA
 * línea de log técnico junto a lo que midió él, para comparar ambos lados y
 * ajustar umbrales. No se persisten, no se auditan y no llevan identificadores.
 */

/** Largo máximo del texto de cada ángulo (`clientYaw` / `clientPitch`). */
export const CLIENT_ANGLE_MAX_LENGTH = 16;
/** Los ángulos son razones adimensionales acotadas a ±99 (ver `signed_pose`). */
export const CLIENT_ANGLE_LIMIT = 99;

const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

/** Ángulos que informó el navegador, ya normalizados a 4 decimales (o `null`). */
export interface ClientPoseAngles {
  yaw: string | null;
  pitch: string | null;
}

export const NO_CLIENT_ANGLES: ClientPoseAngles = { yaw: null, pitch: null };

/**
 * Normaliza un ángulo del navegador. Ausente, vacío, demasiado largo, no
 * numérico (incluye `NaN`, `Infinity`, notación exponencial) o fuera de ±99 →
 * `null`: se ignora, nunca es un error de la request.
 */
export function parseClientAngle(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const text = raw.trim();
  if (
    text.length === 0 ||
    text.length > CLIENT_ANGLE_MAX_LENGTH ||
    !PLAIN_DECIMAL.test(text)
  ) {
    return null;
  }
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) > CLIENT_ANGLE_LIMIT) {
    return null;
  }
  return value.toFixed(4);
}

export function parseClientAngles(
  rawYaw: unknown,
  rawPitch: unknown,
): ClientPoseAngles {
  return { yaw: parseClientAngle(rawYaw), pitch: parseClientAngle(rawPitch) };
}

function fmt(value: number | null): string {
  return value === null ? '-' : value.toFixed(4);
}

/**
 * La línea `[FACE-POSE]`: pose pedida, resultado, pose detectada y ángulos del
 * servidor y del navegador. Sin `userId`, organización ni IP.
 */
export function formatFacePoseLog(input: {
  expected: string;
  result: string;
  detected: string | null;
  yaw: number | null;
  pitch: number | null;
  client: ClientPoseAngles;
}): string {
  return (
    `[FACE-POSE] expected=${input.expected} result=${input.result} ` +
    `detected=${input.detected ?? 'null'} yaw=${fmt(input.yaw)} pitch=${fmt(input.pitch)} ` +
    `clientYaw=${input.client.yaw ?? '-'} clientPitch=${input.client.pitch ?? '-'}`
  );
}
