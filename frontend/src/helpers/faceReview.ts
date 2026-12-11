import { pedestrianPassageFacePath, pedestrianPassageSnapshotPath } from '@/helpers/mediaPaths'
import {
  AGREEMENT_LABELS,
  BUCKET_TEXT,
  CLASSIFICATION_LABELS,
  DUPLICATES_NOTICES,
  FORM_ERRORS,
  NO_VALUE,
  OUTCOME_HELP,
  OUTCOME_LABELS,
  REASON_EXPLANATIONS,
  REASON_LABELS,
  REVIEW_STATUS_LABELS,
} from '@/helpers/faceReviewMessages'
import { isFaceReviewOutcome } from '@/types/faceReview'
import type {
  FaceDuplicates,
  FaceReviewItem,
  FaceReviewMetrics,
  FaceReviewOutcome,
  FaceReviewReason,
  ScoreBucket,
  ScoreDistribution,
  ThresholdSweepRow,
} from '@/types/faceReview'

/**
 * Lógica pura de la pantalla de revisión de la identificación facial en sombra (sin red, sin React).
 * Textos en `faceReviewMessages.ts`. Nada de aquí abre, decide ni cambia nada: solo describe resultados.
 */

// ---------------------------------------------------------------------------------------------
// Motivos y clasificación
// ---------------------------------------------------------------------------------------------

export function faceReviewReasonLabel(reason: FaceReviewReason): string {
  return REASON_LABELS[reason] ?? REASON_LABELS.unknown
}

export function faceReviewReasonExplanation(reason: FaceReviewReason): string {
  return REASON_EXPLANATIONS[reason] ?? REASON_EXPLANATIONS.unknown
}

/**
 * - `identified`: el sistema propuso a alguien (`reason: identified` o hay `matched`; la persona puede ya no estar disponible).
 * - `not_comparable`: no hubo con qué o qué comparar (`empty_gallery`, `no_frames`).
 * - `unidentified`: comparó y no propuso a nadie (`no_majority`, `low_score`, `low_margin`, desconocido).
 */
export type FaceIdentificationClass = 'identified' | 'unidentified' | 'not_comparable'

export function classifyIdentification(item: Pick<FaceReviewItem, 'identification'>): FaceIdentificationClass {
  const { reason, matched } = item.identification
  if (reason === 'identified' || matched !== null) return 'identified'
  if (reason === 'empty_gallery' || reason === 'no_frames') return 'not_comparable'
  return 'unidentified'
}

export function classificationLabel(classification: FaceIdentificationClass): string {
  return CLASSIFICATION_LABELS[classification]
}

export type FaceReviewStatus = 'pending' | FaceReviewOutcome

export function faceReviewStatus(item: Pick<FaceReviewItem, 'review'>): FaceReviewStatus {
  return item.review ? item.review.outcome : 'pending'
}

export function faceReviewStatusLabel(status: FaceReviewStatus): string {
  return REVIEW_STATUS_LABELS[status]
}

/**
 * ¿La revisión coincide con la propuesta del sistema?
 *  - `true`: confirmó a la misma persona propuesta, o descartó un paso sin propuesta.
 *  - `false`: confirmó a otra persona, descartó una propuesta, o confirmó a alguien cuando no hubo propuesta.
 *  - `null`: sin revisar, inutilizable, o no se puede saber (una de las dos personas ya no existe).
 */
export function reviewAgreesWithProposal(item: FaceReviewItem): boolean | null {
  const { review } = item
  if (!review || review.outcome === 'unusable') return null
  const proposed = item.identification.matched
  const kind = classifyIdentification(item)

  if (review.outcome === 'unknown') return kind !== 'identified'
  // confirmed
  if (kind !== 'identified') return false
  if (proposed === null || review.confirmed === null) return null
  return proposed.id === review.confirmed.id
}

export type FaceReviewAgreement = 'agrees' | 'disagrees' | 'undetermined'

export function reviewAgreement(item: FaceReviewItem): FaceReviewAgreement {
  const agrees = reviewAgreesWithProposal(item)
  return agrees === null ? 'undetermined' : agrees ? 'agrees' : 'disagrees'
}

export function agreementLabel(agreement: FaceReviewAgreement): string {
  return AGREEMENT_LABELS[agreement]
}

// ---------------------------------------------------------------------------------------------
// Formulario de revisión
// ---------------------------------------------------------------------------------------------

export interface FaceReviewDraft {
  outcome: FaceReviewOutcome | null
  userId: string | null
}

export type FaceReviewFormResult =
  | { ok: true; value: { outcome: FaceReviewOutcome; userId?: string } }
  | { ok: false; field: 'outcome' | 'userId'; error: string }

/**
 * `confirmed` exige persona; con `unknown` y `unusable` no se manda (el servidor la rechaza), así que se descarta
 * aunque el borrador la traiga.
 */
export function validateFaceReviewDraft(draft: FaceReviewDraft): FaceReviewFormResult {
  const { outcome } = draft
  if (outcome === null) return { ok: false, field: 'outcome', error: FORM_ERRORS.outcomeRequired }
  if (!isFaceReviewOutcome(outcome)) return { ok: false, field: 'outcome', error: FORM_ERRORS.invalidOutcome }
  if (outcome !== 'confirmed') return { ok: true, value: { outcome } }
  const userId = draft.userId?.trim() ?? ''
  if (userId === '') return { ok: false, field: 'userId', error: FORM_ERRORS.personRequired }
  return { ok: true, value: { outcome, userId } }
}

/** Borrador inicial: sin decisión (el revisor debe elegir) y, si el sistema propuso a alguien, esa persona preseleccionada para confirmarla rápido. */
export function defaultFaceReviewDraft(item: FaceReviewItem): FaceReviewDraft {
  if (item.review) return { outcome: item.review.outcome, userId: item.review.confirmed?.id ?? null }
  return { outcome: null, userId: item.identification.matched?.id ?? null }
}

export function outcomeLabel(outcome: FaceReviewOutcome): string {
  return OUTCOME_LABELS[outcome]
}

export function outcomeHelp(outcome: FaceReviewOutcome): string {
  return OUTCOME_HELP[outcome]
}

// ---------------------------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------------------------

/** Parecido (0..1) como porcentaje con un decimal y coma: `0.623` -> `62,3 %` (con espacio sin corte antes del %). `null`/no finito -> `—`. */
export function formatSimilarity(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NO_VALUE
  return `${(Math.round(value * 1000) / 10).toFixed(1).replace('.', ',')}\u00a0%`
}

/** Número 0..1 con dos decimales y coma (umbrales y tramos): `0.4` -> `0,40`. */
export function formatThreshold(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NO_VALUE
  return value.toFixed(2).replace('.', ',')
}

/** Texto de un tramo de la distribución de parecido: "menos de 0,15", "0,15 a 0,20", "0,60 o más". */
export function describeScoreBucket(bucket: Pick<ScoreBucket, 'from' | 'to'>): string {
  const { from, to } = bucket
  if (from === null && to === null) return NO_VALUE
  if (from === null) return BUCKET_TEXT.below(formatThreshold(to))
  if (to === null) return BUCKET_TEXT.atLeast(formatThreshold(from))
  return BUCKET_TEXT.between(formatThreshold(from), formatThreshold(to))
}

/** Cada tramo con su parte sobre los pasos que tienen parecido (`count / (total - withoutScore)`; 0 si no hay datos). */
export function distributionShares(distribution: ScoreDistribution): { label: string; count: number; share: number }[] {
  const scored = distribution.total - distribution.withoutScore
  return distribution.buckets.map((bucket) => ({
    label: describeScoreBucket(bucket),
    count: bucket.count,
    share: scored > 0 ? bucket.count / scored : 0,
  }))
}

// ---------------------------------------------------------------------------------------------
// Imágenes
// ---------------------------------------------------------------------------------------------

/** Rutas del recorte del rostro y de la foto del paso (las mismas lecturas del paso peatonal; `null` si no hay imagen). */
export function faceReviewImagePaths(item: Pick<FaceReviewItem, 'passageId' | 'hasFace' | 'hasSnapshot'>): { face: string | null; snapshot: string | null } {
  const source = { id: item.passageId, hasFace: item.hasFace, hasSnapshot: item.hasSnapshot }
  return { face: pedestrianPassageFacePath(source), snapshot: pedestrianPassageSnapshotPath(source) }
}

// ---------------------------------------------------------------------------------------------
// Métricas
// ---------------------------------------------------------------------------------------------

/** Una tasa SIEMPRE con su denominador. `rate` es `null` si el denominador es 0 (no hay datos), nunca `NaN`. */
export interface FaceReviewRate {
  numerator: number
  denominator: number
  /** 0..1, o `null` sin datos. */
  rate: number | null
  /** Porcentaje con un decimal (`formatSimilarity`), o `—` sin datos. */
  percent: string
}

export function makeRate(numerator: number, denominator: number): FaceReviewRate {
  const valid = Number.isFinite(numerator) && Number.isFinite(denominator) && denominator > 0
  const rate = valid ? numerator / denominator : null
  return { numerator, denominator: Number.isFinite(denominator) ? denominator : 0, rate, percent: formatSimilarity(rate) }
}

export interface FaceReviewSummary {
  /** Aciertos entre lo que el sistema propuso: correctas / (correctas + equivocadas + falsas). */
  precision: FaceReviewRate
  /** Personas registradas reconocidas: correctas / (correctas + equivocadas + omitidas). */
  recall: FaceReviewRate
  /** Desconocidos a los que se propuso a alguien: falsas / (falsas + desconocidos bien dejados). */
  falseAcceptance: FaceReviewRate
  /** Revisados sobre el total de identificaciones. */
  reviewedShare: FaceReviewRate
  /** Hay al menos un paso evaluado. */
  hasData: boolean
  /** El cálculo no cubrió todo lo revisado (tope del servidor). */
  partial: boolean
}

export function summarizeFaceReviewMetrics(metrics: FaceReviewMetrics): FaceReviewSummary {
  const { correctIdentifications: correct, incorrectIdentifications: incorrect, falseIdentifications: falseOnes, missed, correctlyUnidentified, evaluated } = metrics.results
  return {
    precision: makeRate(correct, correct + incorrect + falseOnes),
    recall: makeRate(correct, correct + incorrect + missed),
    falseAcceptance: makeRate(falseOnes, falseOnes + correctlyUnidentified),
    reviewedShare: makeRate(metrics.totals.reviewed, metrics.totals.identifications),
    hasData: evaluated > 0,
    partial: metrics.truncated,
  }
}

export interface ThresholdSweepReading {
  threshold: number
  thresholdText: string
  /** Pasos que seguirían aceptados, y de ellos cuántos eran correctos. */
  stillAccepted: number
  /** Aciertos entre los que siguen aceptados (`—` si ninguno sigue). */
  precision: FaceReviewRate
  /** Aciertos que se perderían al subir el umbral hasta aquí. */
  correctLost: number
  /** Errores (equivocadas y falsas) que se evitarían. */
  errorsAvoided: number
  /** Aciertos que se conservan sobre los que había con el umbral actual. */
  correctKept: FaceReviewRate
}

/** Lectura de la tabla de barrido: de menor a mayor umbral, con tasas protegidas contra división por cero. */
export function readThresholdSweep(rows: readonly ThresholdSweepRow[]): ThresholdSweepReading[] {
  return [...rows]
    .sort((a, b) => a.threshold - b.threshold)
    .map((row) => ({
      threshold: row.threshold,
      thresholdText: formatThreshold(row.threshold),
      stillAccepted: row.stillAccepted,
      precision: makeRate(row.stillAcceptedCorrect, row.stillAccepted),
      correctLost: row.noLongerAcceptedWereCorrect,
      errorsAvoided: Math.max(0, row.noLongerAccepted - row.noLongerAcceptedWereCorrect),
      correctKept: makeRate(row.stillAcceptedCorrect, row.stillAcceptedCorrect + row.noLongerAcceptedWereCorrect),
    }))
}

// ---------------------------------------------------------------------------------------------
// Duplicados
// ---------------------------------------------------------------------------------------------

/** Avisos de recorte de la búsqueda de duplicados (vacío si no hubo recorte). */
export function duplicatesNotices(duplicates: Pick<FaceDuplicates, 'peopleTruncated' | 'pairsTruncated'>): string[] {
  const notices: string[] = []
  if (duplicates.peopleTruncated) notices.push(DUPLICATES_NOTICES.peopleTruncated)
  if (duplicates.pairsTruncated) notices.push(DUPLICATES_NOTICES.pairsTruncated)
  return notices
}
