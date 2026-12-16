import { pedestrianPassageFacePath, pedestrianPassageSnapshotPath } from '@/helpers/mediaPaths'
import { householdUnitLabel } from '@/types/household'
import {
  AGGREGATION_LABELS,
  AGREEMENT_LABELS,
  BUCKET_TEXT,
  CLASSIFICATION_LABELS,
  DUPLICATES_NOTICES,
  FORM_ERRORS,
  NO_VALUE,
  OUTCOME_HELP,
  OUTCOME_LABELS,
  PEOPLE_SEARCH,
  REASON_EXPLANATIONS,
  REASON_LABELS,
  REVIEW_STATUS_LABELS,
} from '@/helpers/faceReviewMessages'
import { FACE_REVIEW_PEOPLE_MAX_SEARCH, FACE_REVIEW_PEOPLE_MIN_SEARCH, isFaceReviewOutcome } from '@/types/faceReview'
import type {
  FaceDuplicatePair,
  FaceReviewAggregation,
  FaceReviewCrop,
  FaceReviewShot,
  FaceDuplicates,
  FaceReviewItem,
  FaceReviewMetrics,
  FaceReviewOutcome,
  FaceReviewPerson,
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

/** Motivo en palabras; `null` (propuesta oculta) no tiene texto: quien lo pide debe haber revisado `isProposalHidden`, y aquí cae en "no reconocido". */
export function faceReviewReasonLabel(reason: FaceReviewReason | null): string {
  return (reason !== null && REASON_LABELS[reason]) || REASON_LABELS.unknown
}

export function faceReviewReasonExplanation(reason: FaceReviewReason | null): string {
  return (reason !== null && REASON_EXPLANATIONS[reason]) || REASON_EXPLANATIONS.unknown
}

/**
 * Revisión a ciegas: ¿la propuesta del sistema está oculta? Entonces `matched: null` NO significa "nadie" y no hay motivo,
 * parecido ni votos que mostrar. Toda lectura de la identificación debe preguntar esto primero.
 */
export function isProposalHidden(item: Pick<FaceReviewItem, 'identification'>): boolean {
  return item.identification.proposalHidden
}

/**
 * - `hidden`: la propuesta aún no se ha visto (revisión a ciegas); no se sabe si el sistema propuso a alguien.
 * - `identified`: el sistema propuso a alguien (`reason: identified` o hay `matched`; la persona puede ya no estar disponible).
 * - `not_comparable`: no hubo con qué o qué comparar (`empty_gallery`, `no_frames`).
 * - `unidentified`: comparó y no propuso a nadie (`no_majority`, `low_score`, `low_margin`, desconocido).
 */
export type FaceIdentificationClass = 'hidden' | 'identified' | 'unidentified' | 'not_comparable'

export function classifyIdentification(item: Pick<FaceReviewItem, 'identification'>): FaceIdentificationClass {
  if (isProposalHidden(item)) return 'hidden'
  const { reason, matched } = item.identification
  if (reason === 'identified' || matched !== null) return 'identified'
  if (reason === 'empty_gallery' || reason === 'no_frames') return 'not_comparable'
  return 'unidentified'
}

export function classificationLabel(classification: FaceIdentificationClass): string {
  return CLASSIFICATION_LABELS[classification]
}

export type FaceReviewStatus = 'pending' | FaceReviewOutcome

/** Una revisión hecha a ciegas: decidió antes de ver la propuesta (`proposalSeen: false`). Pendiente = no. */
export function isBlindReview(item: Pick<FaceReviewItem, 'review'>): boolean {
  return item.review !== null && item.review.proposalSeen === false
}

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
 *  - `null`: sin revisar, inutilizable, propuesta oculta, o no se puede saber (una de las dos personas ya no existe).
 */
export function reviewAgreesWithProposal(item: FaceReviewItem): boolean | null {
  const { review } = item
  if (!review || review.outcome === 'unusable') return null
  if (isProposalHidden(item)) return null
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

/**
 * Borrador inicial. Un paso pendiente parte VACÍO (sin decisión y sin persona), nunca con la persona propuesta por el
 * sistema, tampoco con la propuesta revelada: preseleccionarla anclaría la decisión. Solo si el paso ya tiene revisión
 * (se cambia una decisión) parte de la decisión anterior del revisor, no de la propuesta.
 */
export function defaultFaceReviewDraft(item: FaceReviewItem): FaceReviewDraft {
  if (item.review) return { outcome: item.review.outcome, userId: item.review.confirmed?.id ?? null }
  return { outcome: null, userId: null }
}

// ---------------------------------------------------------------------------------------------
// Filtros del listado
// ---------------------------------------------------------------------------------------------

/**
 * El filtro por motivo solo existe entre los pasos ya revisados: con pendientes (o sin distinguir) revelaría la propuesta
 * y el servidor responde 400. `reviewedFilter`: `true` revisados, `false` pendientes, `null`/`undefined` todos.
 */
export function canFilterByReason(reviewedFilter: boolean | null | undefined): boolean {
  return reviewedFilter === true
}

// ---------------------------------------------------------------------------------------------
// Buscador de personas
// ---------------------------------------------------------------------------------------------

/** El término tal como se manda: sin espacios en los bordes y de a lo más 80 caracteres. */
export function normalizePeopleSearch(raw: string): string {
  return raw.trim().slice(0, FACE_REVIEW_PEOPLE_MAX_SEARCH).trim()
}

/** ¿El término alcanza para buscar (2 o más caracteres tras recortar)? Con menos el servidor responde vacío. */
export function canSearchPeople(raw: string): boolean {
  return normalizePeopleSearch(raw).length >= FACE_REVIEW_PEOPLE_MIN_SEARCH
}

/** Aviso mientras se escribe: solo cuando hay algo escrito pero no alcanza (campo vacío no regaña). */
export function peopleSearchHint(raw: string): string | null {
  const term = normalizePeopleSearch(raw)
  return term.length > 0 && term.length < FACE_REVIEW_PEOPLE_MIN_SEARCH ? PEOPLE_SEARCH.minChars : null
}

/**
 * Texto secundario de una persona del buscador: "Casa 12 · Familia Pérez". Si falta una de las dos, la otra; si faltan
 * ambas, `null` (no se muestra nada). El nombre de la familia va tal como está guardado.
 */
export function describeReviewPerson(person: Pick<FaceReviewPerson, 'unit' | 'family'>): string | null {
  const unit = householdUnitLabel(person.unit?.identifier ?? null)
  const family = person.family?.name.trim() ?? ''
  const parts = [unit, family].filter((part): part is string => part !== null && part !== '')
  return parts.length > 0 ? parts.join(' · ') : null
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

/**
 * Ruta del recorte `position` de un paso (`GET /biometrics/review/passages/:passageId/shots/:position`). Dato biométrico:
 * se pide con el cliente autenticado. El super-administrador debe indicar `organizationId`; para el resto se ignora.
 */
export function faceReviewShotPath(passageId: string, position: number, organizationId?: string): string {
  const base = `/biometrics/review/passages/${encodeURIComponent(passageId)}/shots/${position}`
  return organizationId ? `${base}?organizationId=${encodeURIComponent(organizationId)}` : base
}

/** Calidad 0..1 como porcentaje entero: `0.623` -> `62 %`. Fuera de rango se acota; no finito -> `—`. */
export function formatShotQuality(quality: number | null | undefined): string {
  if (quality === null || quality === undefined || !Number.isFinite(quality)) return NO_VALUE
  return `${Math.round(Math.min(1, Math.max(0, quality)) * 100)}\u00a0%`
}

/** Momento del recorte respecto del cruce: `-0.4` -> `−0,4 s` (signo menos real), `0.4` -> `+0,4 s`, `0` -> `0,0 s`. `null` -> `—`. */
export function formatShotOffset(dt: number | null | undefined): string {
  if (dt === null || dt === undefined || !Number.isFinite(dt)) return NO_VALUE
  const rounded = Math.round(dt * 10) / 10
  const text = Math.abs(rounded).toFixed(1).replace('.', ',')
  if (rounded < 0) return `\u2212${text}\u00a0s`
  return `${rounded > 0 ? '+' : ''}${text}\u00a0s`
}

/** Cómo se combinaron los recortes, en palabras; `null` si el worker no lo informó. */
export function faceReviewAggregationLabel(aggregation: FaceReviewAggregation | null): string | null {
  return aggregation === null ? null : AGGREGATION_LABELS[aggregation]
}

/**
 * Recorte que mejor representa el paso:
 *  - con puntajes (`crops`): el de mayor similitud (si el sistema propuso a alguien, entre los que se parecían a esa persona);
 *  - sin ellos: el de mayor calidad (no revela la propuesta, sirve en la revisión a ciegas).
 * En empate gana el primero (orden en que vienen). `null` si no hay recortes.
 */
export function bestShotPosition(
  shots: readonly Pick<FaceReviewShot, 'position' | 'quality'>[],
  crops: readonly FaceReviewCrop[] | null,
  matchedId: string | null,
): { position: number; basis: 'similarity' | 'quality' } | null {
  if (shots.length === 0) return null
  const scored = (crops ?? []).filter((crop) => crop.top1 !== null && shots.some((shot) => shot.position === crop.position))
  if (scored.length > 0) {
    const ofMatched = matchedId === null ? [] : scored.filter((crop) => crop.top1User?.id === matchedId)
    const pool = ofMatched.length > 0 ? ofMatched : scored
    let best = pool[0]
    for (const crop of pool) if ((crop.top1 ?? -Infinity) > (best.top1 ?? -Infinity)) best = crop
    return { position: best.position, basis: 'similarity' }
  }
  let best = shots[0]
  for (const shot of shots) if (shot.quality > best.quality) best = shot
  return { position: best.position, basis: 'quality' }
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

/** Con menos revisiones evaluadas que esto, las tasas se mueven mucho con un solo caso. */
export const MIN_RELIABLE_SAMPLE = 30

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
  /** Pasos evaluados que sostienen las tasas (con `blind`, solo los revisados a ciegas). */
  evaluated: number
  /** Hay datos pero menos de `MIN_RELIABLE_SAMPLE` evaluados: las cifras son orientativas. Sin datos es `false` (ahí va el aviso de "sin datos"). */
  isSmallSample: boolean
  /** Revisiones a ciegas del rango (siempre presente en la respuesta). */
  blindReviewed: number
  /** Las tasas cuentan solo revisiones a ciegas. */
  blind: boolean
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
    evaluated,
    isSmallSample: evaluated > 0 && evaluated < MIN_RELIABLE_SAMPLE,
    blindReviewed: metrics.totals.blindReviewed,
    blind: metrics.blind,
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

/** ¿Las dos cuentas del par son del mismo hogar (misma familia, o misma unidad si no hay familia en ambas)? Sin dato, `false`. */
export function duplicatePairHouseholds(pair: Pick<FaceDuplicatePair, 'a' | 'b'>): { sameHousehold: boolean; sameFamily: boolean; sameUnit: boolean } {
  const sameFamily = pair.a.family !== null && pair.b.family !== null && pair.a.family.id === pair.b.family.id
  const sameUnit = pair.a.unit !== null && pair.b.unit !== null && pair.a.unit.id === pair.b.unit.id
  return { sameHousehold: sameFamily || sameUnit, sameFamily, sameUnit }
}

/** Avisos de recorte de la búsqueda de duplicados (vacío si no hubo recorte). */
export function duplicatesNotices(duplicates: Pick<FaceDuplicates, 'peopleTruncated' | 'pairsTruncated'>): string[] {
  const notices: string[] = []
  if (duplicates.peopleTruncated) notices.push(DUPLICATES_NOTICES.peopleTruncated)
  if (duplicates.pairsTruncated) notices.push(DUPLICATES_NOTICES.pairsTruncated)
  return notices
}
