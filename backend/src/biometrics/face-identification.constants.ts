import { FACE_MODEL_MAX_LENGTH } from './biometrics.constants';

/**
 * Identificación facial "en sombra" (entrega 3.C): el worker compara a quien
 * cruza el acceso peatonal contra los rostros registrados y manda el resultado
 * junto con el paso. El backend lo guarda aparte y SOLO lo lee la revisión de
 * la administración (`biometrics.review`). No abre ni decide nada.
 * Contrato: `contracts/pedestrian-passage.json` (`ingest.rules.identity`) y
 * `contracts/biometrics.json` (`shadow`).
 */

/** Motivos que puede mandar el worker (conjunto cerrado). */
export const WORKER_IDENTIFICATION_REASONS = [
  'identified',
  'empty_gallery',
  'no_frames',
  'no_majority',
  'low_score',
  'low_margin',
] as const;

/**
 * Motivos que se guardan: los mismos que manda el worker. Si el identificado ya
 * no está registrado (revocó) al llegar el paso, NO se guarda ninguna fila.
 */
export const STORED_IDENTIFICATION_REASONS = WORKER_IDENTIFICATION_REASONS;
export type WorkerIdentificationReason =
  (typeof WORKER_IDENTIFICATION_REASONS)[number];
export type StoredIdentificationReason = WorkerIdentificationReason;

/** Resultado de la revisión humana de un paso. */
export const REVIEW_OUTCOMES = ['confirmed', 'unknown', 'unusable'] as const;
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number];

/** Largos de columna = largos de los DTO. */
export const IDENTIFICATION_REASON_MAX_LENGTH = 32;
export const IDENTIFICATION_REVIEW_OUTCOME_MAX_LENGTH = 16;
export const IDENTIFICATION_MODEL_MAX_LENGTH = FACE_MODEL_MAX_LENGTH;
export const GALLERY_VERSION_MAX_LENGTH = 64;

/** Cotas de los números que manda el worker. */
export const IDENTITY_SCORE_RANGE = { min: -1, max: 1 } as const;
export const IDENTITY_MARGIN_RANGE = { min: -1, max: 2 } as const;
export const IDENTITY_MAX_COUNT = 16;

/**
 * Tope de personas de la galería que se entrega al worker. Con 5 poses por
 * persona son hasta 10.000 vectores (~20 MB en base64 ~27 MB): por encima de
 * esto la entrega dejaría de ser razonable por HTTP y habría que rediseñarla.
 */
export const FACE_GALLERY_MAX_PEOPLE = 2000;

/**
 * Duplicados entre cuentas: similitud coseno mínima por defecto para listar un
 * par. ESTIMACIÓN SIN CALIBRAR (no hay datos propios del piloto todavía).
 */
export const DEFAULT_DUPLICATE_MIN_SIMILARITY = 0.55;
/** Piso de `minSimilarity` en duplicados: por debajo casi todo par es 'parecido' (ruido y coste de respuesta). */
export const MIN_DUPLICATE_SIMILARITY_FLOOR = 0.45;
/** Cada cuántas filas el cálculo de duplicados cede el event loop. */
export const DUPLICATE_YIELD_EVERY_ROWS = 25;
/** Tolerancia al comparar números que el worker redondea a 4 decimales. */
export const IDENTITY_ROUNDING_TOLERANCE = 1e-4;

/**
 * Coste de `GET /biometrics/review/duplicates`: se comparan TODOS los pares
 * (O(n^2) productos de 512 dimensiones). Con 400 personas son 79.800 pares
 * (~1 s de CPU en el hilo del servidor). Más personas del mismo modelo: se
 * comparan solo las primeras `MAX_DUPLICATE_PEOPLE` (orden estable por id) y
 * la respuesta lo dice (`truncated: true`).
 */
export const MAX_DUPLICATE_PEOPLE = 400;
/** Búsqueda de personas para confirmar (`GET /biometrics/review/people`). */
export const REVIEW_PEOPLE_SEARCH_MIN = 2;
export const REVIEW_PEOPLE_SEARCH_MAX = 80;
export const REVIEW_PEOPLE_DEFAULT_LIMIT = 10;
export const REVIEW_PEOPLE_MAX_LIMIT = 20;

/** Pares que devuelve el listado de duplicados (los más parecidos primero). */
export const MAX_DUPLICATE_PAIRS = 100;

/** Barrido de umbral de las métricas: 0,15 a 0,60 en pasos de 0,05. */
export const METRICS_THRESHOLD_SWEEP: readonly number[] = Array.from(
  { length: 10 },
  (_, index) => Math.round((0.15 + index * 0.05) * 100) / 100,
);

/** Filas de revisión que entran en las métricas (cota de memoria; la respuesta avisa si se alcanza). */
export const MAX_METRICS_ROWS = 20_000;

export const REVIEW_PAGE_MAX_LIMIT = 100;
export const REVIEW_PAGE_DEFAULT_LIMIT = 25;

/** Cómo el worker juntó los cuadros de un paso en la decisión (campo `aggregation`, opcional). */
export const FACE_AGGREGATIONS = ['vote', 'mean', 'topk'] as const;
export type FaceAggregation = (typeof FACE_AGGREGATIONS)[number];
export const FACE_AGGREGATION_MAX_LENGTH = 8;

/**
 * Un `crop` es el resultado de comparar UN recorte del paso con la galería
 * (alineado por posición con `face_shots`). `top1UserId` es a quién se parecía
 * más ese recorte, aunque la decisión final del paso no lo aceptara: se
 * guarda SOLO dentro de la fila de `face_identifications` (que vive
 * `RETENTION_IMAGES_DAYS` y se anula/borra al revocar a esa persona).
 */
export interface StoredFaceCrop {
  top1UserId: string | null;
  top1: number | null;
  top2: number | null;
}
