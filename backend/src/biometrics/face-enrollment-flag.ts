import type { ConfigService } from '@nestjs/config';
import { parseBooleanFlag } from '../config/env.validation';

/**
 * Interruptor global `FACE_ENROLLMENT_ENABLED` (default apagado). Una sola
 * lectura para el registro del rostro y para la galería que se entrega al
 * worker: con la función apagada no sale ningún vector.
 */
export function isFaceEnrollmentEnabled(config: ConfigService): boolean {
  return parseBooleanFlag(
    'FACE_ENROLLMENT_ENABLED',
    config.get<string>('FACE_ENROLLMENT_ENABLED'),
    false,
  );
}

/**
 * Interruptor `FACE_GALLERY_DERIVED_ENABLED` (default APAGADO): con él encendido
 * la galería del worker incluye los vectores derivados de las selfies
 * (`source = 'selfie_derived'`) y el job de administración (`POST
 * /biometrics/derived/regenerate`) puede generarlos. NO hay generación
 * automática: solo ese job manual. Apagado: no se generan, no se entregan y los
 * ya generados quedan guardados sin salir.
 */
export function isFaceGalleryDerivedEnabled(config: ConfigService): boolean {
  return parseBooleanFlag(
    'FACE_GALLERY_DERIVED_ENABLED',
    config.get<string>('FACE_GALLERY_DERIVED_ENABLED'),
    false,
  );
}

/**
 * Interruptor `FACE_CAMERA_LEARNING_ENABLED` (default APAGADO): aprender
 * vectores de la cámara desde las confirmaciones del revisor. Es biometría
 * nueva derivada de imágenes de la cámara: encenderlo exige que el texto de
 * consentimiento vigente la cubra (ver `FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION`,
 * decisión legal pendiente). Apagarlo no borra lo ya aprendido (eso lo purga la
 * revocación o el TTL); solo deja de aprender.
 */
export function isFaceCameraLearningEnabled(config: ConfigService): boolean {
  return parseBooleanFlag(
    'FACE_CAMERA_LEARNING_ENABLED',
    config.get<string>('FACE_CAMERA_LEARNING_ENABLED'),
    false,
  );
}

/** Versión mínima del texto de consentimiento que habilita aprender (default '2.0'). */
export const DEFAULT_CAMERA_LEARNING_MIN_CONSENT_VERSION = '2.0';

/**
 * `FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION`: solo se aprende de quien aceptó
 * esta versión del texto o una posterior (comparación numérica por partes:
 * 2.10 > 2.9). Permite exigir p. ej. '2.1' sin tocar código.
 */
export function faceCameraLearningMinConsentVersion(
  config: ConfigService,
): string {
  const raw = config.get<string>('FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION');
  const value = raw?.trim();
  return value ? value : DEFAULT_CAMERA_LEARNING_MIN_CONSENT_VERSION;
}

/** Compara versiones `a.b` numéricamente: <0, 0, >0. Partes ausentes valen 0; no numérica = 0. */
export function compareConsentVersions(a: string, b: string): number {
  const parts = (version: string): number[] =>
    version.split('.').map((part) => {
      const parsed = Number.parseInt(part, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    });
  const left = parts(a);
  const right = parts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Similitud mínima de un recorte con las selfies de la persona confirmada (default 0.30). */
export const DEFAULT_CAMERA_LEARNING_MIN_SIMILARITY = 0.3;

/** `FACE_CAMERA_LEARNING_MIN_SIMILARITY` (0..1); vacía o inválida = default. */
export function faceCameraLearningMinSimilarity(config: ConfigService): number {
  const raw = config.get<string>('FACE_CAMERA_LEARNING_MIN_SIMILARITY')?.trim();
  if (!raw) return DEFAULT_CAMERA_LEARNING_MIN_SIMILARITY;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : DEFAULT_CAMERA_LEARNING_MIN_SIMILARITY;
}
