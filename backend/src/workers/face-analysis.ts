import {
  ALIGNED_CROP_MAX_BYTES,
  EMBED_ALIGNED_MAX_CROPS,
  EMBEDDING_BYTES,
  EMBEDDING_DIMENSIONS,
  FACE_MODEL_MAX_LENGTH,
  FACE_POSES,
  MANAGER_REJECTION_REASONS,
  type FacePose,
  type ManagerRejectionReason,
} from '../biometrics/biometrics.constants';
import { hasJpegSignature } from '../storage/jpeg-image';

/** Tolerancia de la norma del vector (el manager lo entrega normalizado). */
const NORM_TOLERANCE = 0.02;

/** Largo máximo del base64 de un recorte de `ALIGNED_CROP_MAX_BYTES` bytes. */
const ALIGNED_B64_MAX_LENGTH = Math.ceil(ALIGNED_CROP_MAX_BYTES / 3) * 4;
const EMBEDDING_B64_LENGTH = Math.ceil(EMBEDDING_BYTES / 3) * 4;

/** Base64 estándar con relleno; recorrido lineal (sin retroceso). */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Análisis de una foto, ya validado en tiempo de ejecución. */
export interface FaceAnalysis {
  accepted: boolean;
  /** Solo los motivos del manager; `different_person` lo decide el backend. */
  reason: ManagerRejectionReason | null;
  expectedPose: FacePose;
  detectedPose: string | null;
  yaw: number | null;
  pitch: number | null;
  facePx: number | null;
  quality: number | null;
  /** Solo con `accepted: true`: 512 float32 (2048 bytes), norma ~1. */
  embedding: Buffer | null;
  /** Solo con `accepted: true`: JPEG 112x112 (<= 64 KB). */
  alignedJpeg: Buffer | null;
  model: string;
}

/** El servicio de rostro no está disponible (apagado, caído, timeout, 5xx, credenciales). */
export class FaceAnalysisUnavailableError extends Error {
  constructor(message = 'El servicio de rostro no está disponible') {
    super(message);
    this.name = 'FaceAnalysisUnavailableError';
  }
}

/**
 * El manager está saturado (429 `{"detail":"face analysis busy"}`, o 503 de
 * espera vencida con ese mismo detalle): reintentable, NO es una caída.
 */
export class FaceAnalysisBusyError extends Error {
  constructor(message = 'El servicio de rostro está ocupado') {
    super(message);
    this.name = 'FaceAnalysisBusyError';
  }
}

/** El manager rechazó la imagen como inválida (400) o demasiado grande (413). */
export class FaceAnalysisImageError extends Error {
  constructor(
    readonly status: 400 | 413,
    message = 'El servicio de rostro rechazó la imagen',
  ) {
    super(message);
    this.name = 'FaceAnalysisImageError';
  }
}

/** La respuesta del manager no cumple el contrato (forma, vector o recorte). */
export class FaceAnalysisInvalidResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FaceAnalysisInvalidResponseError';
  }
}

function invalid(detail: string): never {
  // El detalle nombra el campo, nunca su contenido (imagen ni vector).
  throw new FaceAnalysisInvalidResponseError(
    `Respuesta de /face/analyze inválida: ${detail}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableNumber(source: Record<string, unknown>, field: string) {
  const value = source[field];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(`${field} no es un número finito`);
  }
  return value;
}

function isOneOf<T extends string>(
  list: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === 'string' && (list as readonly string[]).includes(value)
  );
}

/** Decodifica base64 estricto y acotado; lanza si no cumple. */
function decodeBase64(value: unknown, field: string, maxLength: number) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value.length % 4 !== 0 ||
    !BASE64.test(value)
  ) {
    return invalid(`${field} no es base64 válido o excede el tope`);
  }
  return Buffer.from(value, 'base64');
}

/**
 * Vector de 512 float32 little-endian: exactamente 2048 bytes, todos los
 * valores finitos y norma ~1 (±0,02).
 */
export function decodeEmbedding(value: unknown): Buffer {
  const bytes = decodeBase64(value, 'embedding_b64', EMBEDDING_B64_LENGTH);
  if (bytes.length !== EMBEDDING_BYTES) {
    return invalid(`embedding_b64 debe medir ${EMBEDDING_BYTES} bytes`);
  }
  let squares = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    const component = bytes.readFloatLE(i * 4);
    if (!Number.isFinite(component)) {
      return invalid('embedding_b64 tiene valores no finitos');
    }
    squares += component * component;
  }
  if (Math.abs(Math.sqrt(squares) - 1) > NORM_TOLERANCE) {
    return invalid('embedding_b64 no está normalizado (norma distinta de 1)');
  }
  return bytes;
}

/** Recorte alineado: JPEG (firma) de hasta `ALIGNED_CROP_MAX_BYTES`. */
export function decodeAlignedJpeg(value: unknown): Buffer {
  const bytes = decodeBase64(value, 'aligned_jpeg_b64', ALIGNED_B64_MAX_LENGTH);
  if (bytes.length > ALIGNED_CROP_MAX_BYTES || !hasJpegSignature(bytes)) {
    return invalid('aligned_jpeg_b64 no es un JPEG pequeño válido');
  }
  return bytes;
}

/**
 * Valida (sin confiar en la forma) el cuerpo de `POST /face/analyze` y lo
 * convierte en un `FaceAnalysis`. Con `accepted: true` exige vector y recorte
 * válidos y `quality` numérica; con `accepted: false`, un `reason` conocido (y
 * descarta cualquier vector o recorte que viniera: no se usan).
 */
export function parseFaceAnalysis(data: unknown): FaceAnalysis {
  if (!isRecord(data)) {
    return invalid('el cuerpo no es un objeto');
  }
  if (typeof data.accepted !== 'boolean') {
    return invalid('accepted no es booleano');
  }
  if (!isOneOf(FACE_POSES, data.expected_pose)) {
    return invalid('expected_pose desconocida');
  }
  if (
    typeof data.model !== 'string' ||
    data.model.trim() === '' ||
    data.model.length > FACE_MODEL_MAX_LENGTH
  ) {
    return invalid('model ausente o demasiado largo');
  }
  const detectedPose = data.detected_pose;
  if (
    detectedPose !== null &&
    detectedPose !== undefined &&
    (typeof detectedPose !== 'string' || detectedPose.length > 32)
  ) {
    return invalid('detected_pose no es texto corto');
  }
  const base = {
    expectedPose: data.expected_pose,
    detectedPose: typeof detectedPose === 'string' ? detectedPose : null,
    yaw: nullableNumber(data, 'yaw'),
    pitch: nullableNumber(data, 'pitch'),
    facePx: nullableNumber(data, 'face_px'),
    quality: nullableNumber(data, 'quality'),
    model: data.model,
  };

  if (!data.accepted) {
    if (!isOneOf(MANAGER_REJECTION_REASONS, data.reason)) {
      return invalid('reason desconocido en un rechazo');
    }
    return {
      accepted: false,
      reason: data.reason,
      ...base,
      embedding: null,
      alignedJpeg: null,
    };
  }
  if (base.quality === null) {
    return invalid('quality ausente en una foto aceptada');
  }
  return {
    accepted: true,
    reason: null,
    ...base,
    embedding: decodeEmbedding(data.embedding_b64),
    alignedJpeg: decodeAlignedJpeg(data.aligned_jpeg_b64),
  };
}

/** Un vector derivado de un recorte (versión degradada). */
export interface DerivedEmbedding {
  embedding: Buffer;
  norm: number | null;
  /** Etiqueta de la degradación que informe el manager (texto corto), si la hay. */
  kind: string | null;
}

/** Resultado de un recorte en `POST /face/embed-aligned`. */
export interface EmbeddedCrop {
  /** 512 float32 (2048 bytes), norma ~1. */
  embedding: Buffer;
  /** Norma del vector SIN normalizar, si el manager la informa. */
  norm: number | null;
  model: string;
  /** Vacío salvo con `degrade: true`. */
  derived: DerivedEmbedding[];
}

function invalidEmbed(detail: string): never {
  throw new FaceAnalysisInvalidResponseError(
    `Respuesta de /face/embed-aligned inválida: ${detail}`,
  );
}

/** Tope de derivados por recorte que se aceptan (defensa ante una respuesta desmedida). */
const MAX_DERIVED_PER_CROP = 8;

function parseDerivedEmbedding(value: unknown): DerivedEmbedding {
  if (typeof value === 'string') {
    return { embedding: decodeEmbedding(value), norm: null, kind: null };
  }
  if (!isRecord(value)) {
    return invalidEmbed('un derivado no es texto ni objeto');
  }
  const norm = nullableNumber(value, 'norm');
  const kindRaw = value.kind ?? value.variant ?? null;
  if (
    kindRaw !== null &&
    (typeof kindRaw !== 'string' || kindRaw.length > 32)
  ) {
    return invalidEmbed('kind de un derivado no es texto corto');
  }
  return {
    embedding: decodeEmbedding(value.embedding_b64),
    norm,
    kind: typeof kindRaw === 'string' ? kindRaw : null,
  };
}

/**
 * Valida (sin confiar en la forma) el cuerpo de `POST /face/embed-aligned`:
 * `{ results: [{ embedding_b64, norm, model, derived }] }` con EXACTAMENTE un
 * resultado por recorte enviado, en el mismo orden. Cada vector debe medir 2048
 * bytes finitos de norma ~1 (`decodeEmbedding`). Lanza
 * `FaceAnalysisInvalidResponseError` (sin contenido) si algo no cumple.
 */
export function parseEmbedAligned(
  data: unknown,
  expected: number,
): EmbeddedCrop[] {
  if (!isRecord(data) || !Array.isArray(data.results)) {
    return invalidEmbed('falta results');
  }
  if (expected > EMBED_ALIGNED_MAX_CROPS || data.results.length !== expected) {
    return invalidEmbed('results no tiene un elemento por recorte');
  }
  return data.results.map((item: unknown): EmbeddedCrop => {
    if (!isRecord(item)) {
      return invalidEmbed('un resultado no es un objeto');
    }
    if (
      typeof item.model !== 'string' ||
      item.model.trim() === '' ||
      item.model.length > FACE_MODEL_MAX_LENGTH
    ) {
      return invalidEmbed('model ausente o demasiado largo');
    }
    const derivedRaw = item.derived ?? [];
    if (
      !Array.isArray(derivedRaw) ||
      derivedRaw.length > MAX_DERIVED_PER_CROP
    ) {
      return invalidEmbed('derived no es una lista acotada');
    }
    return {
      embedding: decodeEmbedding(item.embedding_b64),
      norm: nullableNumber(item, 'norm'),
      model: item.model,
      derived: derivedRaw.map(parseDerivedEmbedding),
    };
  });
}
