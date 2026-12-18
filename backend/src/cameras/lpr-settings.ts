import type { GuardianZone } from './entities/camera.entity';

/**
 * Configuración de visión LPR por cámara (`Camera.lprSettings`, jsonb).
 * `null` en la columna = defaults globales del worker. Todos los campos son
 * opcionales: el worker mezcla lo presente sobre sus defaults.
 */
export type LprAction = 'register' | 'access';
export type LprDirection = 'entry' | 'exit' | 'both';
/**
 * Cuándo emite el worker una patente confirmada:
 * - `read` (default si falta): basta con leerla `confirmReads` veces.
 * - `lineCrossing`: además el vehículo debe cruzar `directionLine` en el
 *   sentido configurado (descarta autos de la calle o estacionados).
 */
export type LprEmitOn = 'read' | 'lineCrossing';

export const LPR_ACTIONS: readonly LprAction[] = ['register', 'access'];
export const LPR_DIRECTIONS: readonly LprDirection[] = [
  'entry',
  'exit',
  'both',
];
export const LPR_EMIT_ON: readonly LprEmitOn[] = ['read', 'lineCrossing'];
export type LprExitSide = 'left' | 'right';
export const LPR_EXIT_SIDES: readonly LprExitSide[] = ['left', 'right'];
/** Longitud mínima (normalizada) de la línea de dirección. */
export const MIN_DIRECTION_LINE_LENGTH = 0.05;
/** Rango del giro del recorte de placa (grados). */
export const MIN_PLATE_ROTATION_DEG = -45;
export const MAX_PLATE_ROTATION_DEG = 45;
export const LPR_DETECTOR_IMGSZ_VALUES = [640, 960, 1280, 1920] as const;

export interface LprCropSettings {
  minWidth?: number;
  /** `null` = sin tope superior. */
  maxWidth?: number | null;
  minRatio?: number;
  maxRatio?: number;
}

/** Punto normalizado (0 a 1) del cuadro. */
export interface LprPoint {
  x: number;
  y: number;
}

/**
 * Línea de cruce que decide la dirección del vehículo (plan G1/G2).
 * `exitSide` = lado hacia el que se mueve el vehículo al SALIR, mirando de
 * `from` a `to`.
 */
export interface LprDirectionLine {
  from: LprPoint;
  to: LprPoint;
  exitSide: LprExitSide;
}

export interface LprSettings {
  action?: LprAction;
  direction?: LprDirection;
  /** Polígonos de detección en coordenadas normalizadas (0 a 1). */
  zone?: GuardianZone[];
  detectorImgsz?: (typeof LPR_DETECTOR_IMGSZ_VALUES)[number];
  sampleFps?: number;
  crop?: LprCropSettings;
  confirmReads?: number;
  /** Línea de cruce para medir la dirección (entrada/salida). */
  directionLine?: LprDirectionLine;
  /**
   * Cuándo emite el worker una patente confirmada. Ausente = `read`
   * (comportamiento histórico). `lineCrossing` exige `directionLine`.
   */
  emitOn?: LprEmitOn;
  /**
   * Grados (-45..45) que se gira el recorte de la placa en sentido
   * antihorario antes del OCR, para enderezar placas inclinadas. Ausente o 0 =
   * sin giro.
   */
  plateRotationDeg?: number;
  /**
   * Esta cámara CUENTA los vehículos que entran o salen del condominio (hoy:
   * Portón HD). Es una regla de métricas del backend: el worker la ignora.
   * Solo las cámaras con `true` alimentan el total de la lectura de patentes;
   * los cruces de las demás se guardan como diagnóstico (`counted = false`).
   * Ausente = `false`.
   */
  countsTraffic?: boolean;
}

/** Respuesta de `GET /workers/cameras/:id/lpr-settings` (contrato con el worker). */
export interface WorkerLprSettingsView {
  cameraId: string;
  enableLpr: boolean;
  lprSettings: LprSettings | null;
}

/**
 * ¿La cámara solo REGISTRA (nunca abre el portón ni escala al conserje)?
 * Fail-closed: una cámara decide acceso SOLO si `lprSettings.action` es
 * `'access'` de forma EXPLÍCITA. `null`, `undefined`, un objeto sin `action`,
 * un valor corrupto en la columna jsonb o cualquier otro `action` -> solo
 * registrar. (Antes, sin configuración la cámara controlaba el acceso.)
 */
export function isRegisterOnly(settings: unknown): boolean {
  if (
    typeof settings !== 'object' ||
    settings === null ||
    Array.isArray(settings)
  ) {
    return true;
  }
  return (settings as { action?: unknown }).action !== 'access';
}

/**
 * ¿La cámara solo emite patentes cuyo vehículo cruzó la línea de dirección
 * (`emitOn: 'lineCrossing'`)? Tolerante a un valor corrupto en el jsonb: solo
 * el literal exacto activa el modo.
 */
export function emitsOnLineCrossing(settings: unknown): boolean {
  if (
    typeof settings !== 'object' ||
    settings === null ||
    Array.isArray(settings)
  ) {
    return false;
  }
  return (settings as { emitOn?: unknown }).emitOn === 'lineCrossing';
}

/**
 * Sentido fijo de una cámara de ACCESO: `entry`/`exit` solo si la cámara
 * decide acceso y lo configuró explícitamente. `both`, ausente, valor corrupto
 * o una cámara de solo registro -> `null` (sin restricción de sentido).
 */
export function fixedAccessDirection(
  settings: unknown,
): 'entry' | 'exit' | null {
  if (isRegisterOnly(settings)) return null;
  const direction = (settings as { direction?: unknown }).direction;
  return direction === 'entry' || direction === 'exit' ? direction : null;
}
