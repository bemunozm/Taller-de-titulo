import { z } from 'zod'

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
})

export type MetricsOverview = z.infer<typeof metricsOverviewSchema>
export type ResponseMetrics = z.infer<typeof responseSchema>
export type OutcomesMetrics = z.infer<typeof outcomesSchema>
export type DailyMetrics = z.infer<typeof dailySchema>
export type CameraMetrics = z.infer<typeof camerasSchema>
export type VisitsMetrics = z.infer<typeof visitsSchema>
export type AlertsMetrics = z.infer<typeof alertsSchema>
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
