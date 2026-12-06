/**
 * Bitácora peatonal del Guardián (contrato compartido con el worker y el
 * frontend: `contracts/pedestrian-passage.json`).
 */

/** Dirección del paso: hacia adentro (`entry`) o hacia afuera (`exit`). */
export const PASSAGE_DIRECTIONS = ['entry', 'exit'] as const;
export type PassageDirection = (typeof PASSAGE_DIRECTIONS)[number];

import { MAX_IMAGE_B64_LENGTH } from '../storage/jpeg-image';

/**
 * Tope del snapshot en base64 (caracteres): el de TODAS las imágenes de
 * ingesta (`contracts/media-storage.json` -> `ingest.imageRules`, 3.000.000,
 * cuadro HD). El body de la ruta es de 4 MB (`common/http/body-limits.ts`).
 */
export const MAX_PASSAGE_SNAPSHOT_B64_LENGTH = MAX_IMAGE_B64_LENGTH;

/**
 * Tolerancia de `crossedAt` contra el reloj del servidor: hasta 5 minutos en
 * el futuro (deriva de reloj del worker) y hasta 24 horas en el pasado. Una
 * fecha fuera de esa ventana es un bug del worker (o un ataque), no un paso.
 */
export const MAX_CROSSED_AT_FUTURE_SKEW_MS = 5 * 60_000;
export const MAX_CROSSED_AT_PAST_AGE_MS = 24 * 60 * 60_000;

/** Máximo de `trackId` (int4 de Postgres). */
export const MAX_TRACK_ID = 2_147_483_647;

/** Item de `GET /pedestrian-passages` (sin la foto). */
export interface PedestrianPassageListItem {
  id: string;
  /** Id (UUID) real de la cámara, aunque el worker la nombre por mountPath. */
  cameraId: string;
  /** Nombre actual de la cámara (`null` solo si se borró entre lecturas). */
  cameraName: string | null;
  direction: PassageDirection;
  /** ISO 8601 en UTC (instante del cruce). */
  crossedAt: string;
  /**
   * Hay foto (clave de R2 o base64 heredado). La imagen NO viaja acá (ni
   * base64 ni la clave): se pide a `GET /pedestrian-passages/:id/snapshot`.
   */
  hasSnapshot: boolean;
}

/**
 * `GET /pedestrian-passages/:id`: igual que un item del listado (también
 * trae `hasSnapshot`).
 */
export type PedestrianPassageDetail = PedestrianPassageListItem;

/** Resultado de `GET /pedestrian-passages`: página y total filtrado. */
export interface PedestrianPassagePage {
  items: PedestrianPassageListItem[];
  total: number;
}

/** Resultado de `GET /pedestrian-passages/stats`. */
export interface PedestrianPassageStats {
  entries: number;
  exits: number;
}
