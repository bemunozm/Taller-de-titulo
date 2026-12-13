import { addDaysToKey, chileDayKey, formatChileClock, startOfChileDay } from '@/helpers/chileTime'
import { classifyIdentification, faceReviewReasonLabel, faceReviewStatus, formatSimilarity, formatThreshold, isProposalHidden } from '@/helpers/faceReview'
import type { FaceReviewStatus } from '@/helpers/faceReview'
import { formatAgo } from '@/helpers/homeFormat'
import { formatDayShort } from '@/helpers/metricsFormat'
import { DETAIL, LOAD_PROBLEMS, OUTCOME_COPY, RESULTS } from '@/helpers/faceReviewViewText'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { ApiError } from '@/helpers/httpErrors'
import { REVIEW_STATUS_LABELS } from '@/helpers/faceReviewMessages'
import {
  FACE_DUPLICATES_DEFAULT_SIMILARITY,
  FACE_REVIEW_REASONS,
  type FaceReviewItem,
  type FaceReviewLatestConfig,
  type FaceReviewProposal,
  type KnownFaceReviewReason,
  type ThresholdSweepRow,
} from '@/types/faceReview'
import type { StatusChipTone } from '@/components/onboarding/StatusChip'

/**
 * Lógica pura de la vista "Reconocimiento en el acceso": estado en la URL, formato de fechas, relato del resultado
 * tras decidir, atajos de teclado y utilidades de la cola. Sin React ni red.
 */

// ---------------------------------------------------------------------------------------------
// Estado en la URL
// ---------------------------------------------------------------------------------------------

export const FACE_REVIEW_TABS = ['review', 'results', 'duplicates'] as const
export type FaceReviewTab = (typeof FACE_REVIEW_TABS)[number]

/** Permiso que abre la vista "Reconocimiento en el acceso" (solo administración). */
export const FACE_REVIEW_PERMISSION = 'biometrics.review'
export const FACE_REVIEW_PATH = '/settings/face-recognition'

export const TAB_PARAM = 'tab'
export const STATUS_PARAM = 'status'
export const REASON_PARAM = 'reason'
export const RANGE_PARAM = 'range'
export const CAMERA_PARAM = 'camera'
export const PAGE_PARAM = 'page'
export const PASSAGE_PARAM = 'passage'
export const ORGANIZATION_PARAM = 'org'
export const DAYS_PARAM = 'days'
export const ALL_REVIEWS_PARAM = 'all'
export const SIMILARITY_PARAM = 'sim'

export const REVIEW_STATUSES = ['pending', 'reviewed', 'all'] as const
export type ReviewStatusFilter = (typeof REVIEW_STATUSES)[number]

export const RANGE_DAYS = [1, 7, 30] as const
export type RangeDays = (typeof RANGE_DAYS)[number]
/** Los pasos se borran a los 30 días: por defecto se mira todo lo que existe. */
export const DEFAULT_RANGE_DAYS: RangeDays = 30

export const RESULT_DAYS = [7, 30] as const
export type ResultDays = (typeof RESULT_DAYS)[number]
export const DEFAULT_RESULT_DAYS: ResultDays = 30

export function readFaceReviewTab(params: URLSearchParams): FaceReviewTab {
  const value = params.get(TAB_PARAM)
  return (FACE_REVIEW_TABS as readonly string[]).includes(value ?? '') ? (value as FaceReviewTab) : 'review'
}

export function readReviewStatus(params: URLSearchParams): ReviewStatusFilter {
  const value = params.get(STATUS_PARAM)
  return (REVIEW_STATUSES as readonly string[]).includes(value ?? '') ? (value as ReviewStatusFilter) : 'pending'
}

/** `true` solo revisados, `false` solo pendientes, `undefined` todos. */
export function reviewedFilterOf(status: ReviewStatusFilter): boolean | undefined {
  if (status === 'reviewed') return true
  if (status === 'pending') return false
  return undefined
}

/** El motivo solo cuenta entre los pasos ya revisados (con pendientes revelaría la propuesta). */
export function readReviewReason(params: URLSearchParams, status: ReviewStatusFilter): KnownFaceReviewReason | undefined {
  if (status !== 'reviewed') return undefined
  const value = params.get(REASON_PARAM)
  return (FACE_REVIEW_REASONS as readonly string[]).includes(value ?? '') ? (value as KnownFaceReviewReason) : undefined
}

export function readRangeDays(params: URLSearchParams): RangeDays {
  const value = Number(params.get(RANGE_PARAM))
  return (RANGE_DAYS as readonly number[]).includes(value) ? (value as RangeDays) : DEFAULT_RANGE_DAYS
}

export function readResultDays(params: URLSearchParams): ResultDays {
  const value = Number(params.get(DAYS_PARAM))
  return (RESULT_DAYS as readonly number[]).includes(value) ? (value as ResultDays) : DEFAULT_RESULT_DAYS
}

/** "Solo revisiones a ciegas" viene activado; `?all=1` lo apaga. */
export function readBlindOnly(params: URLSearchParams): boolean {
  return params.get(ALL_REVIEWS_PARAM) !== '1'
}

export function readPage(params: URLSearchParams): number {
  const value = Number(params.get(PAGE_PARAM))
  return Number.isInteger(value) && value >= 1 ? value : 1
}

/** Opciones del control de parecido mínimo: de 45 a 95 %, de a 5. */
export const SIMILARITY_OPTIONS: readonly number[] = [0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]

/** Parecido mínimo de la búsqueda de duplicados: solo vale una de las opciones del control; cualquier otro valor usa el de siempre. */
export function readMinSimilarity(params: URLSearchParams): number {
  const raw = params.get(SIMILARITY_PARAM)
  if (raw === null || raw.trim() === '') return FACE_DUPLICATES_DEFAULT_SIMILARITY
  const value = Number(raw)
  return SIMILARITY_OPTIONS.find((option) => Number.isFinite(value) && Math.abs(option - value) < 0.0001) ?? FACE_DUPLICATES_DEFAULT_SIMILARITY
}

/** Inicio (hora de Chile) del primer día de un rango de `days` días que termina hoy; estable durante el día. */
export function rangeStartIso(days: number, dayKey: string): string {
  return startOfChileDay(addDaysToKey(dayKey, -(days - 1))).toISOString()
}

// ---------------------------------------------------------------------------------------------
// Estado y fechas de un paso
// ---------------------------------------------------------------------------------------------

export function statusChipOf(item: Pick<FaceReviewItem, 'review'>): { tone: StatusChipTone; label: string } {
  const status: FaceReviewStatus = faceReviewStatus(item)
  const tone: StatusChipTone = status === 'pending' ? 'accent' : status === 'confirmed' ? 'success' : 'muted'
  return { tone, label: REVIEW_STATUS_LABELS[status] }
}

export function directionLabel(direction: FaceReviewItem['direction']): string {
  return direction === 'entry' ? 'Entró' : 'Salió'
}

/** "hace 12 min", "ayer 22:08" o "8 dic 22:08" (hora de Chile). */
export function formatPassageWhen(iso: string, now: Date): string {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const thenKey = chileDayKey(then)
  const todayKey = chileDayKey(now)
  if (thenKey === todayKey) return formatAgo(iso, now)
  const clock = formatChileClock(iso)
  if (thenKey === addDaysToKey(todayKey, -1)) return `ayer ${clock}`
  return `${formatDayShort(thenKey)} ${clock}`
}

/** "Hoy, 17:42", "Ayer, 22:08" o "8 dic, 22:08". */
export function formatPassageMoment(iso: string, now: Date): string {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const thenKey = chileDayKey(then)
  const todayKey = chileDayKey(now)
  const clock = formatChileClock(iso)
  if (thenKey === todayKey) return `Hoy, ${clock}`
  if (thenKey === addDaysToKey(todayKey, -1)) return `Ayer, ${clock}`
  return `${formatDayShort(thenKey)}, ${clock}`
}

/** "13 dic 2026 · hace 12 min". */
export function formatPassageDateLine(iso: string, now: Date): string {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const key = chileDayKey(then)
  return `${formatDayShort(key)} ${key.slice(0, 4)} · ${formatAgo(iso, now)}`
}

// ---------------------------------------------------------------------------------------------
// Cola
// ---------------------------------------------------------------------------------------------

/**
 * La fila recién guardada se queda en su lugar hasta pasar al siguiente: si el servidor ya no la trae en la lista de
 * pendientes, se vuelve a poner en la posición donde estaba.
 */
export function withKeptItem(items: readonly FaceReviewItem[], kept: { item: FaceReviewItem; index: number } | null): FaceReviewItem[] {
  if (!kept || items.some((entry) => entry.passageId === kept.item.passageId)) return [...items]
  const next = [...items]
  next.splice(Math.min(Math.max(kept.index, 0), next.length), 0, kept.item)
  return next
}

/** El siguiente paso pendiente después del actual (da la vuelta al llegar al final); `null` si no queda otro. */
export function nextPendingItem(items: readonly FaceReviewItem[], currentId: string | null): FaceReviewItem | null {
  if (items.length === 0) return null
  const start = currentId === null ? -1 : items.findIndex((entry) => entry.passageId === currentId)
  for (let step = 1; step <= items.length; step += 1) {
    const candidate = items[(start + step) % items.length]
    if (candidate.passageId !== currentId && candidate.review === null) return candidate
  }
  return null
}

// ---------------------------------------------------------------------------------------------
// Qué se puede decidir
// ---------------------------------------------------------------------------------------------

/** Sin recorte (o sin permiso para verlo) solo cabe "No se distingue": nadie puede confirmar a quien no ve. */
export function canConfirmPerson(input: { hasCrop: boolean; canSeeImages: boolean }): boolean {
  return input.hasCrop && input.canSeeImages
}

/** ¿La cuenta puede ver la foto y el recorte? Exigen `detections.read` y `condominium.view-all` (o ser super administrador). */
export function canViewReviewImages(permissions: { has: (permission: string) => boolean; isSuperAdmin: boolean }): boolean {
  return permissions.isSuperAdmin || (permissions.has('detections.read') && permissions.has('condominium.view-all'))
}

// ---------------------------------------------------------------------------------------------
// Resultado tras decidir
// ---------------------------------------------------------------------------------------------

export type OutcomeTone = 'success' | 'warning' | 'neutral'

export interface OutcomeNarrative {
  tone: OutcomeTone
  title: string
  lines: string[]
  /** Cuenta como acierto, error o nada en Resultados. */
  footnote: string | null
  /** Línea corta de los detalles técnicos ("4 de 5 recortes · margen 0,12 · umbral 0,40"); `null` si no hay. */
  technicalSummary: string | null
  technicalRows: ReadonlyArray<readonly [string, string]>
}

function similarityText(score: number | null): string | null {
  return score === null ? null : formatSimilarity(score)
}

function technicalOf(item: FaceReviewItem): Pick<OutcomeNarrative, 'technicalSummary' | 'technicalRows'> {
  const { votes, frames, margin, threshold, reason } = item.identification
  const summary = DETAIL.technicalSummary(votes, frames, margin, threshold, formatThreshold)
  const rows: Array<readonly [string, string]> = []
  if (votes !== null && frames !== null) rows.push([DETAIL.technicalLabels.crops, `${votes} de ${frames}`])
  if (margin !== null) rows.push([DETAIL.technicalLabels.margin, formatThreshold(margin)])
  if (threshold !== null) rows.push([DETAIL.technicalLabels.threshold, formatThreshold(threshold)])
  if (reason !== null) rows.push([DETAIL.technicalLabels.reason, faceReviewReasonLabel(reason)])
  return { technicalSummary: summary === '' ? null : summary, technicalRows: rows }
}

/**
 * Lo que se le muestra al revisor después de decidir: si coincide con la propuesta del sistema, si propuso a otra
 * persona, o si no identificó a nadie. `null` mientras la propuesta siga oculta o el paso esté pendiente.
 */
export function describeReviewOutcome(item: FaceReviewItem, proposal?: FaceReviewProposal | null): OutcomeNarrative | null {
  const { review } = item
  if (!review) return null
  const revealed = proposal && proposal.passageId === item.passageId ? proposal : null
  const view = isProposalHidden(item) ? revealed : item.identification
  if (view === null) return null

  const merged: FaceReviewItem = isProposalHidden(item)
    ? { ...item, identification: { ...item.identification, matched: revealed?.matched ?? null, score: revealed?.score ?? null, margin: revealed?.margin ?? null, votes: revealed?.votes ?? null, frames: revealed?.frames ?? null, reason: revealed?.reason ?? null, proposalHidden: false } }
    : item
  const kind = classifyIdentification(merged)
  const proposed = merged.identification.matched
  const similarity = similarityText(merged.identification.score)
  const reasonText = merged.identification.reason === null ? '' : faceReviewReasonLabel(merged.identification.reason)
  const technical = technicalOf(merged)
  const seenLine = review.proposalSeen ? [OUTCOME_COPY.seenNote] : []

  const make = (tone: OutcomeTone, title: string, lines: string[], footnote: string | null): OutcomeNarrative => ({
    tone,
    title,
    lines: [...lines, ...seenLine],
    footnote,
    ...technical,
  })

  if (review.outcome === 'unusable') {
    const systemLine =
      kind === 'identified' && proposed
        ? OUTCOME_COPY.systemProposed(proposed.name, similarity)
        : OUTCOME_COPY.reasonLine(reasonText || OUTCOME_COPY.nobodyTitle, similarity)
    return make('neutral', OUTCOME_COPY.unusableTitle, [OUTCOME_COPY.unusableBody, systemLine], null)
  }

  if (kind === 'identified' && proposed === null) {
    return make('neutral', OUTCOME_COPY.incomparableTitle, [OUTCOME_COPY.proposedGone], null)
  }

  if (review.outcome === 'confirmed') {
    if (kind === 'identified' && proposed && review.confirmed && proposed.id === review.confirmed.id) {
      return make('success', OUTCOME_COPY.agreeTitle, [OUTCOME_COPY.alsoSaid(proposed.name, similarity)], OUTCOME_COPY.hit)
    }
    if (kind === 'identified' && proposed) {
      return make(
        'warning',
        OUTCOME_COPY.disagreeTitle,
        [OUTCOME_COPY.youConfirmed(review.confirmed?.name ?? null), OUTCOME_COPY.systemProposed(proposed.name, similarity)],
        OUTCOME_COPY.miss,
      )
    }
    return make(
      'neutral',
      OUTCOME_COPY.nobodyTitle,
      [OUTCOME_COPY.youConfirmed(review.confirmed?.name ?? null), OUTCOME_COPY.reasonLine(reasonText, similarity), OUTCOME_COPY.notSaved],
      OUTCOME_COPY.miss,
    )
  }

  // unknown: "no es nadie registrado"
  if (kind === 'identified' && proposed) {
    return make('warning', OUTCOME_COPY.disagreeTitle, [OUTCOME_COPY.youSaidNobody, OUTCOME_COPY.systemProposed(proposed.name, similarity)], OUTCOME_COPY.miss)
  }
  return make('neutral', OUTCOME_COPY.nobodyAgreeTitle, [OUTCOME_COPY.reasonLine(reasonText, similarity), OUTCOME_COPY.notSaved], OUTCOME_COPY.hit)
}

// ---------------------------------------------------------------------------------------------
// Atajos de teclado
// ---------------------------------------------------------------------------------------------

export type FaceReviewShortcut = 'focus-search' | 'choose-unknown' | 'choose-unusable' | 'next'

export interface ShortcutEventLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  repeat?: boolean
  defaultPrevented?: boolean
  target: EventTarget | null
}

const TYPING_TARGET = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="dialog"], [role="alertdialog"]'

/**
 * Qué atajo pide esta tecla, o `null`. No se dispara con modificadores, mientras se escribe en un campo, un select o un
 * diálogo (tampoco si hay un diálogo abierto en la página), ni al mantener la tecla apretada.
 */
export function resolveShortcut(event: ShortcutEventLike, options: { dialogOpen: boolean }): FaceReviewShortcut | null {
  if (options.dialogOpen || event.defaultPrevented || event.isComposing || event.repeat) return null
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null
  const target = event.target
  if (target instanceof Element && target.closest(TYPING_TARGET) !== null) return null
  switch (event.key) {
    case '1':
      return 'focus-search'
    case '2':
      return 'choose-unknown'
    case '3':
      return 'choose-unusable'
    case 'ArrowDown':
      return 'next'
    default:
      return null
  }
}

// ---------------------------------------------------------------------------------------------
// Resultados
// ---------------------------------------------------------------------------------------------

const SAME_THRESHOLD = 0.0001

/** La fila del barrido cuyo umbral es exactamente el de la última comparación; `null` si ninguna coincide. */
export function sweepRowMatching(rows: readonly ThresholdSweepRow[], threshold: number): ThresholdSweepRow | null {
  return rows.find((row) => Math.abs(row.threshold - threshold) < SAME_THRESHOLD) ?? null
}

/** Pasos con propuesta que sostiene el barrido: los que siguen aceptados más los que dejarían de estarlo en la primera fila. */
export function sweepProposedCount(rows: readonly ThresholdSweepRow[]): number {
  if (rows.length === 0) return 0
  const first = [...rows].sort((a, b) => a.threshold - b.threshold)[0]
  return first.stillAccepted + first.noLongerAccepted
}

/** "13 de diciembre"; `null` si la fecha no se entiende (el rótulo omite entonces el "el …"). */
function longDate(iso: string): string | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', timeZone: 'America/Santiago' }).format(date)
}

/**
 * Línea que dice el umbral de la última comparación y dónde cae respecto de la tabla. Sin dato (`null`: aún no hay
 * comparaciones o el servidor no lo informa) no afirma ningún umbral y lo dice.
 */
export function describeLatestConfig(config: FaceReviewLatestConfig | null, rows: readonly ThresholdSweepRow[]): string {
  if (config === null) return RESULTS.latestConfigNone
  const threshold = formatThreshold(config.threshold)
  const when = longDate(config.usedAt)
  if (sweepRowMatching(rows, config.threshold) !== null || rows.length === 0) return RESULTS.latestConfig(threshold, when)
  const sorted = [...rows].sort((a, b) => a.threshold - b.threshold)
  const below = [...sorted].reverse().find((row) => row.threshold < config.threshold)
  const above = sorted.find((row) => row.threshold > config.threshold)
  if (below && above) return RESULTS.latestConfigBetween(threshold, formatThreshold(below.threshold), formatThreshold(above.threshold))
  return RESULTS.latestConfigOutside(threshold, formatThreshold(sorted[0].threshold))
}

// ---------------------------------------------------------------------------------------------
// Errores de carga
// ---------------------------------------------------------------------------------------------

export function isRateLimited(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429
}

/** Texto de un error de carga: el 429 tiene el suyo; el resto, el del servidor si es legible o `fallback`. */
export function loadErrorMessage(error: unknown, fallback: string): string {
  return isRateLimited(error) ? LOAD_PROBLEMS.rateLimited : friendlyErrorMessage(error, fallback)
}
