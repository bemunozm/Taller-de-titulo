import { z } from 'zod'
import { PASSAGE_ENTRY_EXIT } from '@/types/pedestrianPassage'

/**
 * Revisión de la identificación facial "en sombra" (`contracts/biometrics.json` -> `shadow.review`,
 * `docs/modulos/biometria.md`). Parseo tolerante: un motivo desconocido cae en `unknown`, una fila ilegible se
 * descarta, un número ausente queda en `null` (o en 0 si es un conteo). Ninguna respuesta trae vectores ni imágenes.
 */

export const FACE_REVIEW_REASONS = ['identified', 'empty_gallery', 'no_frames', 'no_majority', 'low_score', 'low_margin'] as const
export type KnownFaceReviewReason = (typeof FACE_REVIEW_REASONS)[number]
/** `unknown`: el servidor mandó un motivo que este cliente no conoce. */
export type FaceReviewReason = KnownFaceReviewReason | 'unknown'

export const FACE_REVIEW_OUTCOMES = ['confirmed', 'unknown', 'unusable'] as const
export type FaceReviewOutcome = (typeof FACE_REVIEW_OUTCOMES)[number]

export function isFaceReviewOutcome(value: unknown): value is FaceReviewOutcome {
  return typeof value === 'string' && (FACE_REVIEW_OUTCOMES as readonly string[]).includes(value)
}

export function toFaceReviewReason(value: unknown): FaceReviewReason {
  return typeof value === 'string' && (FACE_REVIEW_REASONS as readonly string[]).includes(value) ? (value as KnownFaceReviewReason) : 'unknown'
}

/** Tope del tamaño de página que acepta el servidor. */
export const FACE_REVIEW_MAX_PAGE_SIZE = 100
export const FACE_REVIEW_PAGE_SIZE = 25

/** El servidor rechaza (400) una similitud mínima menor a esta en la búsqueda de duplicados. */
export const FACE_DUPLICATES_MIN_SIMILARITY = 0.45
export const FACE_DUPLICATES_DEFAULT_SIMILARITY = 0.55

export interface FaceReviewPerson {
  id: string
  name: string
}

export interface FaceIdentification {
  /** Persona que el sistema propuso; `null` si no identificó a nadie o esa persona ya revocó o fue suprimida. */
  matched: FaceReviewPerson | null
  score: number | null
  margin: number | null
  votes: number
  frames: number
  reason: FaceReviewReason
  model: string
  /** Umbral con que decidió el worker; `null` si el servidor no lo informó. */
  threshold: number | null
  minMargin: number | null
  createdAt: string
}

export interface FaceReviewDecision {
  outcome: FaceReviewOutcome
  /** Persona que el revisor indicó (solo con `confirmed`; `null` si fue suprimida). */
  confirmed: FaceReviewPerson | null
  reviewedBy: FaceReviewPerson | null
  reviewedAt: string | null
}

export interface FaceReviewItem {
  passageId: string
  cameraId: string
  cameraName: string | null
  direction: (typeof PASSAGE_ENTRY_EXIT)[number]
  crossedAt: string
  /** Hay recorte del rostro: `GET /pedestrian-passages/:id/face` (ver `faceReviewImagePaths`). */
  hasFace: boolean
  /** Hay foto del paso: `GET /pedestrian-passages/:id/snapshot`. */
  hasSnapshot: boolean
  identification: FaceIdentification
  /** `null`: pendiente de revisión. */
  review: FaceReviewDecision | null
}

export interface FaceReviewPage {
  items: FaceReviewItem[]
  total: number
  page: number
  limit: number
}

export interface FaceReviewListParams {
  page?: number
  limit?: number
  /** `true` solo revisados, `false` solo pendientes, sin valor todos. */
  reviewed?: boolean
  reason?: KnownFaceReviewReason
  /** ISO 8601 con zona, inclusive (hora del cruce). */
  from?: string
  to?: string
  /** UUID del condominio. Obligatorio para el super-administrador; el servidor lo ignora para un administrador de condominio. */
  organizationId?: string
}

export interface FaceReviewSubmission {
  passageId: string
  outcome: FaceReviewOutcome
  /** Obligatorio con `confirmed`; prohibido con los otros. */
  userId?: string
  organizationId?: string
}

export interface FaceReviewRange {
  from?: string
  to?: string
  organizationId?: string
}

// ---------------------------------------------------------------------------------------------
// Listado y revisión
// ---------------------------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

const finiteOrNull = z.number().finite().nullable().catch(null)
const countSchema = z.number().int().nonnegative().catch(0)

const personSchema = z.object({ id: z.string().min(1), name: z.string().catch('') })
const nullablePerson = personSchema.nullable().catch(null)

const identificationSchema = z.object({
  matched: nullablePerson,
  score: finiteOrNull,
  margin: finiteOrNull,
  votes: countSchema,
  frames: countSchema,
  reason: z.unknown().transform(toFaceReviewReason),
  model: z.string().catch(''),
  threshold: finiteOrNull,
  minMargin: finiteOrNull,
  createdAt: z.string().catch(''),
})

const decisionSchema = z.object({
  outcome: z.string().refine(isFaceReviewOutcome),
  confirmed: nullablePerson,
  reviewedBy: nullablePerson,
  reviewedAt: z.string().nullable().catch(null),
})

const itemSchema = z.object({
  passageId: z.string().min(1),
  cameraId: z.string().catch(''),
  cameraName: z.string().nullish().catch(null),
  direction: z.enum(PASSAGE_ENTRY_EXIT),
  crossedAt: z.string().catch(''),
  hasFace: z.boolean().catch(false),
  hasSnapshot: z.boolean().catch(false),
  identification: identificationSchema,
  // Una revisión que no se entiende NO se lee como "pendiente": la fila se descarta.
  review: decisionSchema.nullable(),
})

/** Un elemento del listado (y la respuesta de `PUT`), o `null` si no se puede leer. */
export function parseFaceReviewItem(data: unknown): FaceReviewItem | null {
  const parsed = itemSchema.safeParse(data)
  if (!parsed.success) return null
  const { cameraName, review, ...rest } = parsed.data
  return {
    ...rest,
    cameraName: cameraName ?? null,
    review: review ? { ...review, outcome: review.outcome as FaceReviewOutcome } : null,
  }
}

export function parseFaceReviewPage(data: unknown, fallback: { page: number; limit: number }): FaceReviewPage {
  const record = asRecord(data) ?? {}
  const items = (Array.isArray(record.items) ? record.items : []).flatMap((entry) => {
    const item = parseFaceReviewItem(entry)
    return item ? [item] : []
  })
  const nonNegative = z.number().int().nonnegative()
  const total = nonNegative.safeParse(record.total)
  const page = nonNegative.safeParse(record.page)
  const limit = nonNegative.safeParse(record.limit)
  return {
    items,
    total: total.success ? total.data : items.length,
    page: page.success && page.data > 0 ? page.data : fallback.page,
    limit: limit.success && limit.data > 0 ? limit.data : fallback.limit,
  }
}

// ---------------------------------------------------------------------------------------------
// Métricas
// ---------------------------------------------------------------------------------------------

export interface ScoreBucket {
  /** `null`: sin límite inferior (tramo "menos de 0,15"). */
  from: number | null
  /** `null`: sin límite superior (tramo "0,60 o más"). */
  to: number | null
  count: number
}

export interface ScoreDistribution {
  total: number
  withoutScore: number
  buckets: ScoreBucket[]
}

export interface ThresholdSweepRow {
  threshold: number
  stillAccepted: number
  stillAcceptedCorrect: number
  stillAcceptedIncorrect: number
  noLongerAccepted: number
  noLongerAcceptedWereCorrect: number
}

export interface FaceReviewResults {
  evaluated: number
  correctIdentifications: number
  incorrectIdentifications: number
  falseIdentifications: number
  missed: number
  correctlyUnidentified: number
  unusable: number
  excludedErased: number
  unidentifiedScores: { registered: ScoreDistribution; unknown: ScoreDistribution }
}

export interface FaceReviewMetrics {
  from: string | null
  to: string | null
  totals: { identifications: number; reviewed: number; pending: number }
  /** Nota del servidor sobre los límites del barrido de umbral; se muestra tal cual. */
  sweepNote: string
  /** `true`: hay más revisados de los que cubre el cálculo (tope del servidor). */
  truncated: boolean
  results: FaceReviewResults
  thresholdSweep: ThresholdSweepRow[]
}

const bucketSchema = z.object({
  from: finiteOrNull,
  to: finiteOrNull,
  count: countSchema,
})

function parseDistribution(data: unknown): ScoreDistribution {
  const record = asRecord(data) ?? {}
  return {
    total: countSchema.parse(record.total),
    withoutScore: countSchema.parse(record.withoutScore),
    buckets: (Array.isArray(record.buckets) ? record.buckets : []).flatMap((entry) => {
      const parsed = bucketSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    }),
  }
}

const sweepRowSchema = z.object({
  threshold: z.number().finite(),
  stillAccepted: countSchema,
  stillAcceptedCorrect: countSchema,
  stillAcceptedIncorrect: countSchema,
  noLongerAccepted: countSchema,
  noLongerAcceptedWereCorrect: countSchema,
})

/** Métricas de `GET /biometrics/review/metrics`; `null` si la respuesta no es un objeto. Los conteos ausentes quedan en 0. */
export function parseFaceReviewMetrics(data: unknown): FaceReviewMetrics | null {
  const record = asRecord(data)
  if (!record) return null
  const totals = asRecord(record.totals) ?? {}
  const results = asRecord(record.results) ?? {}
  const scores = asRecord(results.unidentifiedScores) ?? {}
  return {
    from: typeof record.from === 'string' ? record.from : null,
    to: typeof record.to === 'string' ? record.to : null,
    totals: {
      identifications: countSchema.parse(totals.identifications),
      reviewed: countSchema.parse(totals.reviewed),
      pending: countSchema.parse(totals.pending),
    },
    sweepNote: typeof record.sweepNote === 'string' ? record.sweepNote : '',
    truncated: record.truncated === true,
    results: {
      evaluated: countSchema.parse(results.evaluated),
      correctIdentifications: countSchema.parse(results.correctIdentifications),
      incorrectIdentifications: countSchema.parse(results.incorrectIdentifications),
      falseIdentifications: countSchema.parse(results.falseIdentifications),
      missed: countSchema.parse(results.missed),
      correctlyUnidentified: countSchema.parse(results.correctlyUnidentified),
      unusable: countSchema.parse(results.unusable),
      excludedErased: countSchema.parse(results.excludedErased),
      unidentifiedScores: { registered: parseDistribution(scores.registered), unknown: parseDistribution(scores.unknown) },
    },
    thresholdSweep: (Array.isArray(record.thresholdSweep) ? record.thresholdSweep : []).flatMap((entry) => {
      const parsed = sweepRowSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    }),
  }
}

// ---------------------------------------------------------------------------------------------
// Duplicados
// ---------------------------------------------------------------------------------------------

export interface FaceDuplicatePair {
  a: FaceReviewPerson
  b: FaceReviewPerson
  /** Similitud coseno 0..1. */
  similarity: number
}

export interface FaceDuplicates {
  items: FaceDuplicatePair[]
  minSimilarity: number | null
  peopleCompared: number
  /** Se compararon solo algunas personas (tope del servidor). */
  peopleTruncated: boolean
  /** Hay más pares de los que se muestran. */
  pairsTruncated: boolean
}

const pairSchema = z.object({ a: personSchema, b: personSchema, similarity: z.number().finite() })

/** Duplicados de `GET /biometrics/review/duplicates`; `null` si la respuesta no es un objeto. */
export function parseFaceDuplicates(data: unknown): FaceDuplicates | null {
  const record = asRecord(data)
  if (!record) return null
  return {
    items: (Array.isArray(record.items) ? record.items : []).flatMap((entry) => {
      const parsed = pairSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    }),
    minSimilarity: finiteOrNull.parse(record.minSimilarity),
    peopleCompared: countSchema.parse(record.peopleCompared),
    peopleTruncated: record.peopleTruncated === true,
    pairsTruncated: record.pairsTruncated === true,
  }
}
