import {
  FACE_AGGREGATIONS,
  IDENTITY_MAX_COUNT,
  IDENTITY_SCORE_RANGE,
  type FaceAggregation,
} from '../biometrics/face-identification.constants';
import {
  hasJpegSignature,
  isJpegBase64,
  readJpegDimensions,
} from '../storage/jpeg-image';
import {
  FACE_SHOT_DT_RANGE,
  FACE_SHOT_NORM_MAX,
  FACE_SHOT_SIZE_PX,
  MAX_FACE_SHOTS,
  MAX_FACE_SHOT_B64_LENGTH,
} from './pedestrian-passage.types';

/** Un recorte ya validado (bytes decodificados) y sus metadatos, en el orden en que llegó. */
export interface DecodedFaceShot {
  position: number;
  bytes: Buffer;
  quality: number;
  detScore: number;
  norm: number | null;
  dt: number;
}

/** Resultado de limpiar `face_shots`: lo válido, qué índices originales sobrevivieron y cuántos llegaron. */
export interface SanitizedFaceShots {
  shots: DecodedFaceShot[];
  /** Índices (en el arreglo recibido) de los recortes que se conservaron. */
  keptIndexes: number[];
  /** Largo del arreglo recibido (0 si no era un arreglo). */
  receivedCount: number;
}

/** Un resultado por recorte, ya limpio (alineado con los recortes conservados). */
export interface SanitizedCrop {
  top1_user_id: string | null;
  top1: number | null;
  top2: number | null;
}

/** Motivo (constante, sin contenido) de un descarte, para el log. */
export type DiscardReporter = (reason: string) => void;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/** Valida UN recorte; devuelve el motivo del descarte o el recorte decodificado. */
function decodeOne(
  raw: unknown,
  position: number,
): DecodedFaceShot | { reason: string } {
  if (!isRecord(raw)) return { reason: 'not_an_object' };
  if (!isJpegBase64(raw.jpeg_b64, MAX_FACE_SHOT_B64_LENGTH)) {
    return { reason: 'bad_base64_or_too_large' };
  }
  if (
    !finiteInRange(raw.quality, 0, 1) ||
    !finiteInRange(raw.det_score, 0, 1) ||
    !finiteInRange(raw.dt, FACE_SHOT_DT_RANGE.min, FACE_SHOT_DT_RANGE.max)
  ) {
    return { reason: 'metadata_out_of_range' };
  }
  const norm = raw.norm ?? null;
  if (norm !== null && !finiteInRange(norm, 0, FACE_SHOT_NORM_MAX)) {
    return { reason: 'metadata_out_of_range' };
  }
  const bytes = Buffer.from(raw.jpeg_b64, 'base64');
  if (!hasJpegSignature(bytes)) return { reason: 'not_a_jpeg' };
  const size = readJpegDimensions(bytes);
  if (
    !size ||
    size.width !== FACE_SHOT_SIZE_PX ||
    size.height !== FACE_SHOT_SIZE_PX
  ) {
    return { reason: 'wrong_size_or_malformed_jpeg' };
  }
  return {
    position,
    bytes,
    quality: raw.quality,
    detScore: raw.det_score,
    norm,
    dt: raw.dt,
  };
}

/**
 * Limpia los recortes de auditoría de un paso (`face_shots`). NUNCA lanza: son
 * un dato accesorio y un recorte defectuoso no debe costar el paso. Cada
 * recorte que incumple (no es objeto, base64/JPEG inválido, sobre el tope de
 * tamaño, no es exactamente `FACE_SHOT_SIZE_PX`x`FACE_SHOT_SIZE_PX`, metadatos
 * fuera de rango) se descarta por separado; lo que pase de `MAX_FACE_SHOTS`
 * también. `onDiscard` recibe solo un motivo fijo, nunca el contenido.
 * Las posiciones se renumeran 0..n-1 entre los conservados.
 */
export function sanitizeFaceShots(
  raw: unknown,
  onDiscard: DiscardReporter,
): SanitizedFaceShots {
  if (raw === undefined || raw === null) {
    return { shots: [], keptIndexes: [], receivedCount: 0 };
  }
  if (!Array.isArray(raw)) {
    onDiscard('face_shots_not_an_array');
    return { shots: [], keptIndexes: [], receivedCount: 0 };
  }
  const shots: DecodedFaceShot[] = [];
  const keptIndexes: number[] = [];
  raw.forEach((item: unknown, index) => {
    if (index >= MAX_FACE_SHOTS) {
      onDiscard('face_shot_over_limit');
      return;
    }
    const decoded = decodeOne(item, shots.length);
    if ('reason' in decoded) {
      onDiscard(`face_shot_${decoded.reason}`);
      return;
    }
    shots.push(decoded);
    keptIndexes.push(index);
  });
  return { shots, keptIndexes, receivedCount: raw.length };
}

/** `aggregation` desconocida o de otro tipo: se descarta (null), no se rechaza el paso. */
export function sanitizeAggregation(
  raw: unknown,
  onDiscard: DiscardReporter,
): FaceAggregation | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw === 'string' &&
    (FACE_AGGREGATIONS as readonly string[]).includes(raw)
  ) {
    return raw as FaceAggregation;
  }
  onDiscard('aggregation_invalid');
  return null;
}

function sanitizeCrop(raw: unknown, onDiscard: DiscardReporter): SanitizedCrop {
  const empty: SanitizedCrop = { top1_user_id: null, top1: null, top2: null };
  if (!isRecord(raw)) {
    onDiscard('crop_not_an_object');
    return empty;
  }
  const score = (value: unknown): number | null =>
    finiteInRange(value, IDENTITY_SCORE_RANGE.min, IDENTITY_SCORE_RANGE.max)
      ? value
      : null;
  const userId =
    typeof raw.top1_user_id === 'string' && UUID_RE.test(raw.top1_user_id)
      ? raw.top1_user_id
      : null;
  return { top1_user_id: userId, top1: score(raw.top1), top2: score(raw.top2) };
}

/**
 * Limpia `identity.crops` y lo deja alineado con los recortes conservados.
 * Sin recortes en el paso se acepta tal cual (no hay con qué alinear). Con
 * recortes, el largo debe coincidir con el recibido: si no, se descartan los
 * `crops` completos (la identificación se guarda sin ellos). Un elemento
 * defectuoso queda como "sin dato" en vez de tirar al resto. NUNCA lanza.
 */
export function sanitizeCrops(
  raw: unknown,
  faceShots: SanitizedFaceShots,
  onDiscard: DiscardReporter,
): SanitizedCrop[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > IDENTITY_MAX_COUNT) {
    onDiscard('crops_invalid');
    return null;
  }
  if (faceShots.receivedCount === 0) {
    return raw.map((crop: unknown) => sanitizeCrop(crop, onDiscard));
  }
  if (raw.length !== faceShots.receivedCount) {
    onDiscard('crops_length_mismatch');
    return null;
  }
  const aligned = faceShots.keptIndexes.map((index) =>
    sanitizeCrop(raw[index], onDiscard),
  );
  return aligned.length > 0 ? aligned : null;
}
