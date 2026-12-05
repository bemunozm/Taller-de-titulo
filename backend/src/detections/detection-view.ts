import type { PlateDetection } from './entities/plate-detection.entity';

/**
 * Vista pública de una detección (contrato `contracts/media-storage.json` ->
 * `read.plateDetection`): sin base64, sin rutas y sin claves de R2; con los
 * flags `hasCrop` / `hasFrame`. Las imágenes se piden a
 * `GET /detections/plates/:id/crop` y `/:id/frame`.
 */
export type DetectionView = Omit<
  PlateDetection,
  'plateCropKey' | 'fullFrameKey' | 'full_frame_path'
> & {
  hasCrop: boolean;
  hasFrame: boolean;
};

/** Campos de `meta` que cargan imágenes y NUNCA salen en una respuesta. */
const IMAGE_META_FIELDS = ['snapshot_jpeg_b64', 'full_frame_jpeg_b64'] as const;

/**
 * Único sanitizador de detecciones. Aplicar en CADA lugar donde la detección
 * viaja hacia afuera (listados, intentos, pendientes, respuesta de ingesta).
 * No muta la entidad. `hasCrop` cuenta también el recorte legacy aún en
 * `meta` (transición hasta que el traspaso lo mueva a R2).
 */
export function toDetectionView(detection: PlateDetection): DetectionView {
  const {
    plateCropKey,
    fullFrameKey,
    full_frame_path: _legacyPath,
    meta,
    ...rest
  } = detection;
  void _legacyPath;
  const legacyCrop =
    typeof meta?.snapshot_jpeg_b64 === 'string' &&
    meta.snapshot_jpeg_b64.length > 0;
  let publicMeta: PlateDetection['meta'] = meta;
  if (meta) {
    const copy: Record<string, unknown> = { ...meta };
    for (const field of IMAGE_META_FIELDS) delete copy[field];
    publicMeta = copy;
  }
  return {
    ...rest,
    meta: publicMeta,
    hasCrop: Boolean(plateCropKey) || legacyCrop,
    hasFrame: Boolean(fullFrameKey),
  };
}

/** Reemplaza `attempt.detection` por su vista pública (si viene cargada). */
export function withDetectionView<
  T extends { detection?: PlateDetection | null },
>(attempt: T): Omit<T, 'detection'> & { detection?: DetectionView | null } {
  const { detection, ...rest } = attempt;
  if (detection === undefined) return rest;
  return {
    ...rest,
    detection: detection ? toDetectionView(detection) : detection,
  };
}
