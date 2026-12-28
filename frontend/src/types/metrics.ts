import { z } from 'zod'
import { CROSSING_DIRECTIONS, CROSSING_READ_BY } from './vehicleCrossing'

/**
 * Contrato de `GET /dashboard/metrics/overview` y `GET /dashboard/metrics/response-time/detailed`.
 * Cada sección llega como `{ ok: true, data } | { ok: false }`: una sección con forma inesperada se
 * trata como fallida (`.catch`) para que no tumbe el resto de la página.
 */

const failedSection = { ok: false as const }

function section<T extends z.ZodTypeAny>(data: T) {
  return z
    .union([z.object({ ok: z.literal(true), data }), z.object({ ok: z.literal(false) })])
    .catch(failedSection)
}

export const RESPONSE_BUCKET_KEYS = ['lt1', '1to2', '2to3', '3to5', 'gt5'] as const

const responseSchema = z.object({
  measured: z.number(),
  withinTarget: z.number(),
  complianceRate: z.number().nullable(),
  targetMs: z.number(),
  targetRate: z.number(),
  typicalMs: z.number().nullable(),
  // Campos nuevos: opcionales para que un servidor que aún no los envía no deje sin sección a la vista.
  averageMs: z.number().nullable().optional(),
  fastestMs: z.number().nullable().optional(),
  slowestMs: z.number().nullable(),
  buckets: z.array(z.object({ key: z.enum(RESPONSE_BUCKET_KEYS), count: z.number() })).length(5),
  slowestCamera: z.object({ id: z.string(), name: z.string(), slowCount: z.number() }).nullable(),
})

const outcomesSchema = z.object({
  openedAlone: z.number(),
  waitedApproval: z.number(),
  notOpened: z.number(),
  expired: z.number(),
  total: z.number(),
  /** Mediana del tiempo medido por categoría (nuevo: opcional por compatibilidad). */
  typicalMs: z
    .object({
      openedAlone: z.number().nullable().optional(),
      waitedApproval: z.number().nullable().optional(),
      notOpened: z.number().nullable().optional(),
      expired: z.number().nullable().optional(),
    })
    .optional(),
})

const dailySchema = z.array(
  z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    vehicles: z.number(),
    pedestrians: z.number(),
  }),
)

const hourlySchema = z
  .union([
    z.object({
      ok: z.literal(true),
      data: z.array(z.object({ weekday: z.number().int().min(1).max(7), hour: z.number().int().min(0).max(23), count: z.number() })),
      peak: z.object({ hourFrom: z.number(), hourTo: z.number() }).nullable(),
    }),
    z.object({ ok: z.literal(false) }),
  ])
  .catch(failedSection)

const camerasSchema = z.array(z.object({ id: z.string(), name: z.string(), active: z.boolean(), count: z.number() }))

const visitsSchema = z.object({
  total: z.number(),
  vehicular: z.number(),
  pedestrian: z.number(),
  typicalStayMinutes: z.number().nullable(),
})

const alertsSchema = z.object({ total: z.number(), reviewed: z.number(), open: z.number() })

export const GATE_STAGE_KEYS = [
  'appear_to_first_read',
  'first_read_to_emit',
  'emit_to_decision',
  'decision_to_order',
  'order_to_confirm',
] as const
export type GateStageKey = (typeof GATE_STAGE_KEYS)[number]

const rateOrNull = z.number().nullable()

const readBucketSchema = z.object({ crossings: z.number(), read: z.number(), unread: z.number() })

/** `plateReadRate` (contracts/metrics-lpr.json): lectura de patentes sobre los vehículos contados. */
const plateReadRateSchema = z.object({
  targetRate: z.number(),
  band: z.object({
    start: z.string(),
    end: z.string(),
    startMinutes: z.number(),
    endMinutes: z.number(),
    timezone: z.string(),
  }),
  countingCameras: z.array(z.object({ id: z.string(), name: z.string() })),
  totals: readBucketSchema.extend({ readRate: rateOrNull, bySelf: z.number(), byOtherCamera: z.number() }),
  daytime: readBucketSchema.extend({ readRate: rateOrNull, meetsTarget: z.boolean().nullable() }),
  nighttime: readBucketSchema.extend({ readRate: rateOrNull }),
  daily: z.array(
    z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      crossings: z.number(),
      read: z.number(),
      readRate: rateOrNull,
      daytimeCrossings: z.number(),
      daytimeRead: z.number(),
      daytimeReadRate: rateOrNull,
    }),
  ),
  hourly: z.array(
    z.object({
      weekday: z.number().int().min(1).max(7),
      hour: z.number().int().min(0).max(23),
      crossings: z.number(),
      read: z.number(),
    }),
  ),
  byReadingCamera: z.array(z.object({ id: z.string(), name: z.string(), read: z.number() })),
})

const stageStatsSchema = z.object({ medianMs: rateOrNull, p95Ms: rateOrNull, averageMs: rateOrNull })

const gatePeriodSchema = z.object({ n: z.number(), medianMs: rateOrNull, withinTarget: z.number(), withinTargetPct: rateOrNull })

/** La misma apertura medida desde que el vehículo cruza la línea de la cámara. */
const gateSinceCrossingSchema = stageStatsSchema.extend({
  n: z.number(),
  withinTarget: z.number(),
  withinTargetPct: rateOrNull,
  withoutCrossing: z.number(),
  daytime: gatePeriodSchema,
  nighttime: gatePeriodSchema,
})

/** `gateResponse` (contracts/metrics-lpr.json): desde que el vehículo aparece hasta que el portón confirma la apertura. */
const gateResponseSchema = z.object({
  n: z.number(),
  medianMs: rateOrNull,
  p95Ms: rateOrNull,
  averageMs: rateOrNull,
  withinTarget: z.number(),
  withinTargetPct: rateOrNull,
  targetMs: z.number(),
  targetRate: z.number(),
  excluded: z.number(),
  stages: z.array(stageStatsSchema.extend({ key: z.enum(GATE_STAGE_KEYS) })),
  total: stageStatsSchema.extend({ key: z.literal('appear_to_confirm') }),
  // Campos nuevos: opcionales para que un servidor que aún no los envía no deje sin sección a la vista.
  daytime: gatePeriodSchema.optional(),
  nighttime: gatePeriodSchema.optional(),
  sinceCrossing: gateSinceCrossingSchema.optional(),
})

export const metricsOverviewSchema = z.object({
  range: z.object({ from: z.string(), to: z.string(), timezone: z.string() }),
  generatedAt: z.string(),
  response: section(responseSchema),
  outcomes: section(outcomesSchema),
  daily: section(dailySchema),
  hourly: hourlySchema,
  cameras: section(camerasSchema),
  visits: section(visitsSchema),
  alerts: section(alertsSchema),
  // Secciones nuevas: opcionales para que un servidor que aún no las envía no deje sin vista a la página.
  plateReadRate: section(plateReadRateSchema).optional(),
  gateResponse: section(gateResponseSchema).optional(),
})

export type MetricsOverview = z.infer<typeof metricsOverviewSchema>
export type ResponseMetrics = z.infer<typeof responseSchema>
export type OutcomesMetrics = z.infer<typeof outcomesSchema>
export type DailyMetrics = z.infer<typeof dailySchema>
export type CameraMetrics = z.infer<typeof camerasSchema>
export type VisitsMetrics = z.infer<typeof visitsSchema>
export type AlertsMetrics = z.infer<typeof alertsSchema>
export type PlateReadRateMetrics = z.infer<typeof plateReadRateSchema>
export type GateResponseMetrics = z.infer<typeof gateResponseSchema>
export type GateStageStats = GateResponseMetrics['stages'][number]
export type GatePeriodStats = z.infer<typeof gatePeriodSchema>
export type GateSinceCrossingMetrics = z.infer<typeof gateSinceCrossingSchema>
export type HourlyMetrics = Extract<MetricsOverview['hourly'], { ok: true }>
export type MetricsSection<T> = { ok: true; data: T } | { ok: false }

export const RESPONSE_OUTCOMES = ['openedAlone', 'waitedApproval', 'notOpened', 'expired', 'other'] as const
export type ResponseOutcome = (typeof RESPONSE_OUTCOMES)[number]

const exportRowSchema = z
  .object({
    attemptId: z.string(),
    detectionId: z.string().nullable(),
    plateMasked: z.string().nullable().optional(),
    cameraId: z.string().nullable(),
    cameraName: z.string().nullable(),
    detectionCreatedAt: z.string().nullable(),
    decidedAt: z.string().optional(),
    /** Nombre anterior de `decidedAt`: se acepta mientras el servidor no esté actualizado. */
    attemptCreatedAt: z.string().optional(),
    decision: z.string(),
    outcome: z.enum(RESPONSE_OUTCOMES).catch('other'),
    method: z.string().nullable(),
    responseTimeMs: z.number(),
    withinTarget: z.boolean(),
    detConfidence: z.number().nullable(),
    ocrConfidence: z.number().nullable(),
  })
  .refine((row) => row.decidedAt !== undefined || row.attemptCreatedAt !== undefined, {
    message: 'Falta la fecha de decisión',
  })
  .transform(({ attemptCreatedAt, decidedAt, plateMasked, ...rest }) => ({
    ...rest,
    plateMasked: plateMasked ?? null,
    decidedAt: decidedAt ?? attemptCreatedAt ?? '',
  }))

export const responseTimeExportSchema = z.object({
  range: z.object({ from: z.string(), to: z.string(), timezone: z.string() }),
  rows: z.array(exportRowSchema),
  total: z.number(),
  truncated: z.boolean(),
})

export type ResponseTimeExport = z.infer<typeof responseTimeExportSchema>
export type ResponseTimeExportRow = ResponseTimeExport['rows'][number]

const exportRange = z.object({ from: z.string(), to: z.string(), timezone: z.string() })

const plateReadRateRowSchema = z.object({
  crossingId: z.string(),
  crossedAt: z.string(),
  cameraId: z.string().nullable(),
  cameraName: z.string().nullable(),
  direction: z.enum(CROSSING_DIRECTIONS),
  readBy: z.enum(CROSSING_READ_BY),
  readingCameraId: z.string().nullable(),
  readingCameraName: z.string().nullable(),
  daytime: z.boolean(),
})

/** `GET /dashboard/metrics/plate-read-rate/detailed`: sin patente en ninguna forma. */
export const plateReadRateExportSchema = z.object({
  range: exportRange,
  rows: z.array(plateReadRateRowSchema),
  total: z.number(),
  truncated: z.boolean(),
})

const gateResponseRowSchema = z.object({
  attemptId: z.string(),
  cameraId: z.string().nullable(),
  cameraName: z.string().nullable(),
  vehicleFirstSeenAt: z.string(),
  openConfirmedAt: z.string(),
  totalMs: z.number(),
  appearToFirstReadMs: z.number(),
  firstReadToEmitMs: z.number(),
  emitToDecisionMs: z.number(),
  decisionToOrderMs: z.number(),
  orderToConfirmMs: z.number(),
  withinTarget: z.boolean(),
  // Opcionales por el mismo motivo; `null` cuando la apertura no tiene un cruce válido.
  crossedAt: z.string().nullable().optional(),
  crossingToConfirmMs: z.number().nullable().optional(),
  withinTargetSinceCrossing: z.boolean().nullable().optional(),
})

/** `GET /dashboard/metrics/gate-response/detailed`. */
export const gateResponseExportSchema = z.object({
  range: exportRange,
  rows: z.array(gateResponseRowSchema),
  total: z.number(),
  truncated: z.boolean(),
})

export type PlateReadRateExport = z.infer<typeof plateReadRateExportSchema>
export type PlateReadRateExportRow = PlateReadRateExport['rows'][number]
export type GateResponseExport = z.infer<typeof gateResponseExportSchema>
export type GateResponseExportRow = GateResponseExport['rows'][number]
