import type { RESPONSE_BUCKET_KEYS } from './metrics.constants';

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
