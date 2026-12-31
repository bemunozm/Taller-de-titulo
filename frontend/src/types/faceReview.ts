import { z } from 'zod'
import { PASSAGE_ENTRY_EXIT } from '@/types/pedestrianPassage'

/**
 * Revisión de la identificación facial "en sombra" (`contracts/biometrics.json` -> `shadow.review`,
 * `docs/modulos/biometria.md`, "Revisión a ciegas"). Parseo tolerante: un motivo desconocido cae en `unknown`, una fila
 * ilegible se descarta, un número ausente queda en `null` (o en 0 si es un conteo). Ninguna respuesta trae vectores ni imágenes.
 *
 * Revisión a ciegas: en un paso PENDIENTE cuya propuesta no se ha visto, el servidor manda `matched`, `score`, `margin`,
 * `votes`, `frames` y `reason` en `null` con `proposalHidden: true`. Ahí `matched: null` NO significa "nadie": hay que
 * mirar `proposalHidden` antes de interpretar la identificación (ver `isProposalHidden` en `helpers/faceReview`).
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

/** Buscador de personas (`GET /biometrics/review/people`): con menos de 2 caracteres el servidor responde vacío. */
export const FACE_REVIEW_PEOPLE_MIN_SEARCH = 2
export const FACE_REVIEW_PEOPLE_MAX_SEARCH = 80
export const FACE_REVIEW_PEOPLE_DEFAULT_LIMIT = 10
export const FACE_REVIEW_PEOPLE_MAX_LIMIT = 20

/** Referencia mínima a una persona (`{ id, name }`) tal como la nombra el servidor en propuestas y revisiones. */
export interface FaceReviewPersonRef {
  id: string
  name: string
}

export interface FaceReviewUnitRef {
  id: string
  identifier: string
}

export interface FaceReviewFamilyRef {
  id: string
  name: string
}

/**
 * Persona que el revisor confirmó (`review.confirmed`), con su casa y hogar EN el condominio. `unit` y `family` ausentes (backend
 * anterior) o ilegibles se leen como `null`. Distinto de `FaceReviewPersonRef`, que usan `matched` y `reviewedBy`.
 */
export interface FaceReviewConfirmedPerson extends FaceReviewPersonRef {
  unit: FaceReviewUnitRef | null
  family: FaceReviewFamilyRef | null
}

/** Resultado del buscador de personas: quien se puede confirmar, con su casa y hogar para distinguir homónimos. */
export interface FaceReviewPerson {
  userId: string
  name: string
  unit: FaceReviewUnitRef | null
  family: FaceReviewFamilyRef | null
}

export interface FaceReviewPeople {
  items: FaceReviewPerson[]
}

export interface FaceIdentification {
  /**
   * Persona que el sistema propuso; `null` si no identificó a nadie, si esa persona ya revocó o fue suprimida, o si
   * `proposalHidden` es `true` (en ese caso NO quiere decir "nadie").
   */
  matched: FaceReviewPersonRef | null
  /** `null` si no hay parecido o si `proposalHidden`. */
  score: number | null
  margin: number | null
  /** `null` solo con `proposalHidden`. */
  votes: number | null
  frames: number | null
  /** `null` solo con `proposalHidden`: el motivo también revelaría la propuesta. */
  reason: FaceReviewReason | null
  /**
   * `true`: paso pendiente cuya propuesta aún no se ha visto (`matched`, `score`, `margin`, `votes`, `frames` y `reason` van
   * en `null`). Se revela con `GET .../proposal`. Ausente (backend anterior) se lee como `false`.
   */
  proposalHidden: boolean
  model: string
  /** Umbral con que decidió el worker; `null` si el servidor no lo informó. */
  threshold: number | null
  minMargin: number | null
  createdAt: string
}

export interface FaceReviewDecision {
  outcome: FaceReviewOutcome
  /** Persona que el revisor indicó (solo con `confirmed`; `null` si fue suprimida). */
  confirmed: FaceReviewConfirmedPerson | null
  reviewedBy: FaceReviewPersonRef | null
  reviewedAt: string | null
  /**
   * `false`: se revisó a ciegas (el revisor decidió antes de ver la propuesta). `true`: la vio, corrigió una decisión, o es
   * una revisión anterior a esta función. Ausente se lee como `true` (conservador: no cuenta como a ciegas).
   */
  proposalSeen: boolean
}

/** Cómo el worker juntó los recortes de un paso en la decisión (`aggregation` de la propuesta). */
export const FACE_REVIEW_AGGREGATIONS = ['topk', 'vote', 'mean'] as const
export type FaceReviewAggregation = (typeof FACE_REVIEW_AGGREGATIONS)[number]

/** Tope de recortes por paso (`MAX_FACE_SHOTS` del servidor): `position` va de 0 a 4. */
export const FACE_REVIEW_MAX_SHOTS = 5

/**
 * Metadatos de un recorte alineado (112x112) con que se auditó el paso (`faceShots[]` del listado). La imagen NO viene:
 * se pide a `GET /biometrics/review/passages/:passageId/shots/:position` (ver `faceReviewShotPath`). Los puntajes contra la
 * galería no van aquí sino en la propuesta (`FaceReviewProposal.crops`), para no romper la revisión a ciegas.
 */
export interface FaceReviewShot {
  /** 0..4. */
  position: number
  /** Calidad del recorte, 0..1. */
  quality: number
  detScore: number | null
  norm: number | null
  /** Segundos respecto del cruce (negativo = antes). `null` si el worker no lo informó. */
  dt: number | null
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
  /** Recortes de auditoría vivos del paso, por posición, tal como vienen. `[]` en pasos antiguos o sin recortes (o si el servidor no los informó). */
  faceShots: FaceReviewShot[]
  identification: FaceIdentification
  /** `null`: pendiente de revisión. */
  review: FaceReviewDecision | null
}

export interface FaceReviewPage {
  items: FaceReviewItem[]
  total: number
  page: number
  limit: number
  /** Pasos con identificación y sin revisar del condominio (independiente de filtros y página); `null` si el servidor no lo informó. */
  pendingCount: number | null
}

export interface FaceReviewListParams {
  page?: number
  limit?: number
  /** `true` solo revisados, `false` solo pendientes, sin valor todos. */
  reviewed?: boolean
  /**
   * Solo se acepta con `reviewed: true` (con pendientes revelaría la propuesta: el servidor responde 400). El cliente lo
   * descarta si `reviewed !== true` (ver `canFilterByReason`).
   */
  reason?: KnownFaceReviewReason
  /** UUID de la cámara: solo los pasos de esa cámara. */
  cameraId?: string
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
  /** `true`: `results` y `thresholdSweep` cuentan solo las revisiones hechas a ciegas. Sin valor o `false`: todas. */
  blind?: boolean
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

const unitSchema = z.object({ id: z.string().min(1), identifier: z.string().catch('') })
const familySchema = z.object({ id: z.string().min(1), name: z.string().catch('') })
const nullableUnit = unitSchema.nullable().catch(null)
const nullableFamily = familySchema.nullable().catch(null)

const confirmedPersonSchema = personSchema.extend({ unit: nullableUnit, family: nullableFamily })
const nullableConfirmedPerson = confirmedPersonSchema.nullable().catch(null)

const identificationSchema = z.object({
    matched: nullablePerson,
    score: finiteOrNull,
    margin: finiteOrNull,
    votes: z.number().int().nonnegative().nullable().catch(null),
    frames: z.number().int().nonnegative().nullable().catch(null),
    reason: z.unknown().optional(),
    // Ausente o ilegible: el default depende de si el paso está revisado (ver `buildIdentification`).
    proposalHidden: z.boolean().optional().catch(undefined),
    model: z.string().catch(''),
    threshold: finiteOrNull,
    minMargin: finiteOrNull,
    createdAt: z.string().catch(''),
})

/**
 * `proposalHidden` ausente (backend desfasado): default SEGURO = oculta mientras el paso sigue pendiente (`review === null`), porque
 * leer un pendiente sin ese campo como "el sistema no identificó a nadie" sesgaría la revisión a ciegas. Un paso revisado no se
 * oculta nunca por default. Con `proposalHidden: true` todo lo que revelaría la propuesta queda en null, venga lo que venga.
 */
function buildIdentification(raw: z.infer<typeof identificationSchema>, reviewed: boolean): FaceIdentification {
  const { reason, votes, frames, proposalHidden: sent, ...rest } = raw
  const proposalHidden = sent ?? !reviewed
  if (proposalHidden) return { ...rest, proposalHidden, matched: null, score: null, margin: null, votes: null, frames: null, reason: null }
  return { ...rest, proposalHidden, votes: votes ?? 0, frames: frames ?? 0, reason: toFaceReviewReason(reason) }
}

const decisionSchema = z.object({
  outcome: z.string().refine(isFaceReviewOutcome),
  confirmed: nullableConfirmedPerson,
  reviewedBy: nullablePerson,
  reviewedAt: z.string().nullable().catch(null),
  // Ausente = true: sin evidencia de que fue a ciegas, no cuenta como tal.
  proposalSeen: z.boolean().catch(true),
})

const itemSchema = z.object({
  passageId: z.string().min(1),
  cameraId: z.string().catch(''),
  cameraName: z.string().nullish().catch(null),
  direction: z.enum(PASSAGE_ENTRY_EXIT),
  crossedAt: z.string().catch(''),
  hasFace: z.boolean().catch(false),
  hasSnapshot: z.boolean().catch(false),
  faceShots: z.unknown().optional(),
  identification: identificationSchema,
  // Una revisión que no se entiende NO se lee como "pendiente": la fila se descarta.
  review: decisionSchema.nullable(),
})

const shotSchema = z.object({
  position: z.number().int().min(0).max(FACE_REVIEW_MAX_SHOTS - 1),
  quality: z.number().finite(),
  detScore: finiteOrNull,
  norm: finiteOrNull,
  dt: finiteOrNull,
})

/** Recortes del paso en el orden en que vienen; ausente (backend anterior) o ilegible -> `[]`, y un recorte ilegible se descarta. */
function parseFaceReviewShots(data: unknown): FaceReviewShot[] {
  return (Array.isArray(data) ? data : []).flatMap((entry) => {
    const parsed = shotSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
}

/** Un elemento del listado (y la respuesta de `PUT`), o `null` si no se puede leer. */
export function parseFaceReviewItem(data: unknown): FaceReviewItem | null {
  const parsed = itemSchema.safeParse(data)
  if (!parsed.success) return null
  const { cameraName, review, identification, faceShots, ...rest } = parsed.data
  return {
    ...rest,
    faceShots: parseFaceReviewShots(faceShots),
    identification: buildIdentification(identification, review !== null),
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
  const pending = nonNegative.safeParse(record.pendingCount)
  return {
    items,
    total: total.success ? total.data : items.length,
    page: page.success && page.data > 0 ? page.data : fallback.page,
    limit: limit.success && limit.data > 0 ? limit.data : fallback.limit,
    pendingCount: pending.success ? pending.data : null,
  }
}

// ---------------------------------------------------------------------------------------------
// Propuesta (revelar a pedido)
// ---------------------------------------------------------------------------------------------

/** Lo que propuso el sistema para un paso (`GET /biometrics/review/passages/:passageId/proposal`). */
/** Resultado de comparar UN recorte con la galería (`crops[]` de la propuesta), alineado por `position` con `faceShots`. */
export interface FaceReviewCrop {
  position: number
  /** A quién se parecía más ese recorte, aunque el paso no se identificara; `null` si esa persona ya no está registrada. */
  top1User: FaceReviewPersonRef | null
  /** Similitud con el más parecido y con el segundo (-1..1); `null` si no hubo. */
  top1: number | null
  top2: number | null
}

export interface FaceReviewProposal {
  passageId: string
  /** Cómo se juntaron los recortes; `null` si el worker no lo informó (o un valor que este cliente no conoce). */
  aggregation: FaceReviewAggregation | null
  /** Resultado por recorte; `null` si el worker no lo mandó. */
  crops: FaceReviewCrop[] | null
  matched: FaceReviewPersonRef | null
  score: number | null
  margin: number | null
  votes: number
  frames: number
  reason: FaceReviewReason
  /** Cuándo se vio por primera vez; `null` en un paso revisado a ciegas o anterior a esta función. */
  proposalSeenAt: string | null
}

const cropSchema = z.object({
  position: z.number().int().min(0).max(FACE_REVIEW_MAX_SHOTS - 1),
  top1User: nullablePerson,
  top1: finiteOrNull,
  top2: finiteOrNull,
})

function toFaceReviewAggregation(value: unknown): FaceReviewAggregation | null {
  return typeof value === 'string' && (FACE_REVIEW_AGGREGATIONS as readonly string[]).includes(value) ? (value as FaceReviewAggregation) : null
}

function parseFaceReviewCrops(data: unknown): FaceReviewCrop[] | null {
  if (!Array.isArray(data)) return null
  return data.flatMap((entry) => {
    const parsed = cropSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
}

const proposalSchema = z.object({
  passageId: z.string().min(1),
  aggregation: z.unknown().optional().transform(toFaceReviewAggregation),
  crops: z.unknown().optional().transform(parseFaceReviewCrops),
  matched: nullablePerson,
  score: finiteOrNull,
  margin: finiteOrNull,
  votes: countSchema,
  frames: countSchema,
  reason: z.unknown().optional().transform(toFaceReviewReason),
  proposalSeenAt: z.string().nullable().catch(null),
})

/** La propuesta revelada, o `null` si la respuesta no se entiende (sin `passageId`). */
export function parseFaceReviewProposal(data: unknown): FaceReviewProposal | null {
  const parsed = proposalSchema.safeParse(data)
  return parsed.success ? parsed.data : null
}

// ---------------------------------------------------------------------------------------------
// Buscador de personas
// ---------------------------------------------------------------------------------------------

const reviewPersonSchema = z.object({
  userId: z.string().min(1),
  name: z.string().catch(''),
  unit: nullableUnit,
  family: nullableFamily,
})

/** Personas de `GET /biometrics/review/people`; `null` si la respuesta no es un objeto. Una fila ilegible se descarta. */
export function parseFaceReviewPeople(data: unknown): FaceReviewPeople | null {
  const record = asRecord(data)
  if (!record) return null
  return {
    items: (Array.isArray(record.items) ? record.items : []).flatMap((entry) => {
      const parsed = reviewPersonSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    }),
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

export interface FaceReviewLatestConfig {
  threshold: number
  minMargin: number
  model: string
  /** ISO 8601: cuándo se guardó esa identificación. */
  usedAt: string
}

export interface FaceReviewMetrics {
  from: string | null
  to: string | null
  /** `true`: `results` y `thresholdSweep` cuentan solo revisiones a ciegas (eco del query; ausente = `false`). */
  blind: boolean
  totals: {
    identifications: number
    reviewed: number
    pending: number
    /** Revisiones a ciegas del rango, con o sin `blind`. */
    blindReviewed: number
  }
  /** Nota del servidor sobre los límites del barrido de umbral; se muestra tal cual. */
  sweepNote: string
  /**
   * Último valor USADO por el worker (de la identificación más reciente del condominio, sin importar `from`/`to` ni `blind`),
   * NO el configurado: un cambio en el worker se ve con la primera comparación posterior. `null`: sin identificaciones, ausente
   * (backend anterior) o ilegible.
   */
  latestConfig: FaceReviewLatestConfig | null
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

const latestConfigSchema = z.object({
  threshold: z.number().finite(),
  minMargin: z.number().finite(),
  model: z.string(),
  usedAt: z.string().min(1),
})

const sweepRowSchema = z.object({
  threshold: z.number().finite(),
  stillAccepted: countSchema,
  stillAcceptedCorrect: countSchema,
  stillAcceptedIncorrect: countSchema,
  noLongerAccepted: countSchema,
  noLongerAcceptedWereCorrect: countSchema,
})

function parseLatestConfig(data: unknown): FaceReviewLatestConfig | null {
  const parsed = latestConfigSchema.safeParse(data)
  return parsed.success ? parsed.data : null
}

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
    blind: record.blind === true,
    totals: {
      identifications: countSchema.parse(totals.identifications),
      reviewed: countSchema.parse(totals.reviewed),
      pending: countSchema.parse(totals.pending),
      blindReviewed: countSchema.parse(totals.blindReviewed),
    },
    sweepNote: typeof record.sweepNote === 'string' ? record.sweepNote : '',
    latestConfig: parseLatestConfig(record.latestConfig),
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

/** Cuenta de un par de duplicados, con su casa y hogar (ausentes = `null`). */
export interface FaceDuplicateAccount extends FaceReviewPersonRef {
  unit: FaceReviewUnitRef | null
  family: FaceReviewFamilyRef | null
}

export interface FaceDuplicatePair {
  a: FaceDuplicateAccount
  b: FaceDuplicateAccount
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

const accountSchema = personSchema.extend({ unit: nullableUnit, family: nullableFamily })
const pairSchema = z.object({ a: accountSchema, b: accountSchema, similarity: z.number().finite() })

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
