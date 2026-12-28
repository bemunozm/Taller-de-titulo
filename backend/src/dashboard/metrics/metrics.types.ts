import type {
  GATE_STAGE_KEYS,
  GATE_TOTAL_KEY,
  RESPONSE_BUCKET_KEYS,
} from './metrics.constants';

export type ResponseBucketKey = (typeof RESPONSE_BUCKET_KEYS)[number];

/** Una sección calculada con éxito; las demás secciones no dependen de ella. */
export type MetricsSection<T> = { ok: true; data: T } | { ok: false };

export interface MetricsRange {
  from: string;
  to: string;
  timezone: string;
}

export interface ResponseSectionData {
  /** Pasadas con tiempo medido (ver contrato: una por intento de acceso). */
  measured: number;
  withinTarget: number;
  /** % (0-100, 1 decimal) de `measured` dentro de la meta; null si no hay datos. */
  complianceRate: number | null;
  targetMs: number;
  targetRate: number;
  /** Mediana en ms; null si no hay datos. */
  typicalMs: number | null;
  /** Promedio en ms (entero); null si no hay datos. */
  averageMs: number | null;
  /** Mínimo en ms (la pasada más rápida); null si no hay datos. */
  fastestMs: number | null;
  /** Máximo en ms; null si no hay datos. */
  slowestMs: number | null;
  buckets: Array<{ key: ResponseBucketKey; count: number }>;
  slowestCamera: { id: string; name: string; slowCount: number } | null;
}

/**
 * Mediana (ms) del tiempo medido de las pasadas de cada resultado final; null
 * si ninguna de esa categoría tiene tiempo medido. Es el MISMO tiempo que
 * `response`: de la detección a la decisión del sistema o al aviso al
 * conserje. En `waitedApproval` es hasta AVISAR, no hasta que una persona
 * aprobó o rechazó.
 */
export interface OutcomeTypicalMs {
  openedAlone: number | null;
  waitedApproval: number | null;
  notOpened: number | null;
  expired: number | null;
}

export interface OutcomesSectionData {
  openedAlone: number;
  waitedApproval: number;
  notOpened: number;
  expired: number;
  total: number;
  typicalMs: OutcomeTypicalMs;
}

export interface DailyPoint {
  /** Día calendario de Chile, `YYYY-MM-DD`. */
  date: string;
  vehicles: number;
  pedestrians: number;
}

export interface HourlyCell {
  /** 1 = lunes … 7 = domingo (ISO). */
  weekday: number;
  /** 0-23, hora de Chile. */
  hour: number;
  count: number;
}

export type HourlySection =
  | {
      ok: true;
      data: HourlyCell[];
      peak: { hourFrom: number; hourTo: number } | null;
    }
  | { ok: false };

export interface CameraCount {
  id: string;
  name: string;
  active: boolean;
  count: number;
}

export interface VisitsSectionData {
  total: number;
  vehicular: number;
  pedestrian: number;
  typicalStayMinutes: number | null;
}

export interface AlertsSectionData {
  total: number;
  reviewed: number;
  open: number;
}

export interface MetricsOverview {
  range: MetricsRange;
  generatedAt: string;
  response: MetricsSection<ResponseSectionData>;
  outcomes: MetricsSection<OutcomesSectionData>;
  daily: MetricsSection<DailyPoint[]>;
  hourly: HourlySection;
  cameras: MetricsSection<CameraCount[]>;
  visits: MetricsSection<VisitsSectionData>;
  alerts: MetricsSection<AlertsSectionData>;
  /** Lectura de patentes sobre los vehículos contados (contracts/metrics-lpr.json). */
  plateReadRate: MetricsSection<PlateReadRateSectionData>;
  /** Respuesta de apertura de aparición a confirmación del relé (contracts/metrics-lpr.json). */
  gateResponse: MetricsSection<GateResponseSectionData>;
}

export type AttemptOutcome =
  | 'openedAlone'
  | 'waitedApproval'
  | 'notOpened'
  | 'expired'
  | 'other';

export interface ResponseTimeExportRow {
  attemptId: string;
  detectionId: string | null;
  /** Patente enmascarada (`AB**12`); el valor completo no sale del servidor. */
  plateMasked: string | null;
  cameraId: string | null;
  cameraName: string | null;
  /** Cuándo se detectó la patente (ISO UTC); null si la detección ya no existe. */
  detectionCreatedAt: string | null;
  /**
   * Cuándo el sistema decidió la pasada o avisó al conserje (ISO UTC): la
   * fecha con la que las métricas agrupan y con la que se ordena la
   * exportación. `decidedAt - detectionCreatedAt` es del orden de
   * `responseTimeMs`.
   */
  decidedAt: string;
  decision: string;
  outcome: AttemptOutcome;
  method: string | null;
  responseTimeMs: number;
  withinTarget: boolean;
  detConfidence: number | null;
  ocrConfidence: number | null;
}

export interface ResponseTimeExport {
  range: MetricsRange;
  rows: ResponseTimeExportRow[];
  /** Filas que cumplen el filtro (puede superar `rows.length`). */
  total: number;
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Métricas LPR de la tesis (contracts/metrics-lpr.json)
// ---------------------------------------------------------------------------

/** Totales de cruces contados (un cruce = un vehículo que entró o salió). */
export interface PlateReadTotals {
  crossings: number;
  read: number;
  unread: number;
  /** % (0-100, 1 decimal) de `crossings` con patente leída; null si no hay cruces. */
  readRate: number | null;
}

export interface PlateReadDailyPoint {
  /** Día calendario de Chile, `YYYY-MM-DD`. */
  date: string;
  crossings: number;
  read: number;
  readRate: number | null;
  daytimeCrossings: number;
  daytimeRead: number;
  daytimeReadRate: number | null;
}

export interface PlateReadHourlyCell {
  /** 1 = lunes … 7 = domingo (ISO). */
  weekday: number;
  /** 0-23, hora de Chile. */
  hour: number;
  crossings: number;
  read: number;
}

export interface PlateReadRateSectionData {
  targetRate: number;
  band: {
    start: string;
    end: string;
    startMinutes: number;
    endMinutes: number;
    timezone: string;
  };
  /** Cámaras que hoy cuentan los vehículos (`lprSettings.countsTraffic`). */
  countingCameras: Array<{ id: string; name: string }>;
  totals: PlateReadTotals & { bySelf: number; byOtherCamera: number };
  daytime: PlateReadTotals & { meetsTarget: boolean | null };
  nighttime: PlateReadTotals;
  daily: PlateReadDailyPoint[];
  /** Siempre 168 celdas (7 días x 24 horas). */
  hourly: PlateReadHourlyCell[];
  byReadingCamera: Array<{ id: string; name: string; read: number }>;
}

export type GateStageKey = (typeof GATE_STAGE_KEYS)[number];

export interface GateStageStats {
  key: GateStageKey | typeof GATE_TOTAL_KEY;
  medianMs: number | null;
  p95Ms: number | null;
  averageMs: number | null;
}

/** Aperturas de una franja (día o noche) según `openConfirmedAt` en hora de Chile. */
export interface GateResponseBandStats {
  n: number;
  medianMs: number | null;
  withinTarget: number;
  withinTargetPct: number | null;
}

/** La misma apertura medida desde que el vehículo cruza la línea de la cámara. */
export interface GateSinceCrossingStats extends GateResponseBandStats {
  p95Ms: number | null;
  averageMs: number | null;
  /** Intentos de `n` (medida desde la aparición) sin cruce válido. */
  withoutCrossing: number;
  daytime: GateResponseBandStats;
  nighttime: GateResponseBandStats;
}

export interface GateResponseSectionData {
  /** Intentos medidos (apertura automática con la cadena de instantes completa y monótona). */
  n: number;
  medianMs: number | null;
  p95Ms: number | null;
  averageMs: number | null;
  withinTarget: number;
  /** % (0-100, 1 decimal) de `n` con total <= `targetMs`; null si n = 0. */
  withinTargetPct: number | null;
  targetMs: number;
  targetRate: number;
  /** Aperturas automáticas confirmadas sin timing completo o con la cadena no monótona. */
  excluded: number;
  stages: GateStageStats[];
  total: GateStageStats & { key: typeof GATE_TOTAL_KEY };
  daytime: GateResponseBandStats;
  nighttime: GateResponseBandStats;
  sinceCrossing: GateSinceCrossingStats;
}

export interface PlateReadExportRow {
  crossingId: string;
  crossedAt: string;
  cameraId: string | null;
  cameraName: string | null;
  direction: 'entry' | 'exit';
  readBy: 'self' | 'other_camera' | 'none';
  readingCameraId: string | null;
  readingCameraName: string | null;
  daytime: boolean;
}

export interface PlateReadExport {
  range: MetricsRange;
  rows: PlateReadExportRow[];
  total: number;
  truncated: boolean;
}

export interface GateResponseExportRow {
  attemptId: string;
  cameraId: string | null;
  cameraName: string | null;
  vehicleFirstSeenAt: string;
  openConfirmedAt: string;
  totalMs: number;
  appearToFirstReadMs: number;
  firstReadToEmitMs: number;
  emitToDecisionMs: number;
  decisionToOrderMs: number;
  orderToConfirmMs: number;
  withinTarget: boolean;
  /** ISO UTC; null si no hay cruce válido. */
  crossedAt: string | null;
  crossingToConfirmMs: number | null;
  withinTargetSinceCrossing: boolean | null;
}

export interface GateResponseExport {
  range: MetricsRange;
  rows: GateResponseExportRow[];
  total: number;
  truncated: boolean;
}
