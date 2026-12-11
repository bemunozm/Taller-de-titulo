import { describe, expect, it } from 'vitest'
import { makeFaceReviewItem, makeFaceReviewMetricsWire } from '@/test/faceReviewFixtures'
import { FACE_REVIEW_REASONS, parseFaceReviewMetrics } from '@/types/faceReview'
import type { FaceReviewDecision, FaceReviewReason } from '@/types/faceReview'
import {
  agreementLabel,
  classifyIdentification,
  defaultFaceReviewDraft,
  describeScoreBucket,
  distributionShares,
  duplicatesNotices,
  faceReviewImagePaths,
  faceReviewReasonExplanation,
  faceReviewReasonLabel,
  faceReviewStatus,
  formatSimilarity,
  formatThreshold,
  makeRate,
  readThresholdSweep,
  reviewAgreement,
  reviewAgreesWithProposal,
  summarizeFaceReviewMetrics,
  validateFaceReviewDraft,
} from './faceReview'
import { FORM_ERRORS, NO_VALUE, REASON_EXPLANATIONS, REASON_LABELS } from './faceReviewMessages'

const decision = (overrides: Partial<FaceReviewDecision> = {}): FaceReviewDecision => ({
  outcome: 'confirmed',
  confirmed: { id: 'u1', name: 'Ana Pérez' },
  reviewedBy: { id: 'admin-1', name: 'Admin' },
  reviewedAt: '2026-12-10T12:00:00.000Z',
  ...overrides,
})

describe('motivos', () => {
  it.each([...FACE_REVIEW_REASONS, 'unknown'] as FaceReviewReason[])('%s tiene etiqueta y explicación propias', (reason) => {
    expect(faceReviewReasonLabel(reason)).toBe(REASON_LABELS[reason])
    expect(faceReviewReasonLabel(reason).length).toBeGreaterThan(3)
    expect(faceReviewReasonExplanation(reason)).toBe(REASON_EXPLANATIONS[reason])
    expect(faceReviewReasonExplanation(reason).endsWith('.')).toBe(true)
  })

  it('las etiquetas y explicaciones no se repiten', () => {
    expect(new Set(Object.values(REASON_LABELS)).size).toBe(Object.keys(REASON_LABELS).length)
    expect(new Set(Object.values(REASON_EXPLANATIONS)).size).toBe(Object.keys(REASON_EXPLANATIONS).length)
  })

  it('un valor fuera del tipo cae en el motivo desconocido', () => {
    expect(faceReviewReasonLabel('inventado' as FaceReviewReason)).toBe(REASON_LABELS.unknown)
    expect(faceReviewReasonExplanation('inventado' as FaceReviewReason)).toBe(REASON_EXPLANATIONS.unknown)
  })

  it('los textos no hablan de privacidad ni prometen efectos', () => {
    const all = [...Object.values(REASON_LABELS), ...Object.values(REASON_EXPLANATIONS)].join(' ').toLowerCase()
    expect(all).not.toMatch(/privacidad|privad|seguro|garantiz|abre|abrir|nadie m[aá]s/)
  })
})

describe('classifyIdentification', () => {
  it.each([
    ['identified', 'identified'],
    ['empty_gallery', 'not_comparable'],
    ['no_frames', 'not_comparable'],
    ['no_majority', 'unidentified'],
    ['low_score', 'unidentified'],
    ['low_margin', 'unidentified'],
    ['unknown', 'unidentified'],
  ] as const)('%s -> %s', (reason, expected) => {
    const matched = reason === 'identified' ? { id: 'u1', name: 'Ana' } : null
    expect(classifyIdentification(makeFaceReviewItem({}, { reason, matched }))).toBe(expected)
  })

  it('identified sin persona (ya revocó) sigue siendo una propuesta', () => {
    expect(classifyIdentification(makeFaceReviewItem({}, { reason: 'identified', matched: null }))).toBe('identified')
  })
})

describe('estado de la revisión y coincidencia', () => {
  it('pendiente o con la decisión', () => {
    expect(faceReviewStatus(makeFaceReviewItem())).toBe('pending')
    expect(faceReviewStatus(makeFaceReviewItem({ review: decision({ outcome: 'unusable', confirmed: null }) }))).toBe('unusable')
  })

  it('confirmar a la misma persona propuesta coincide; a otra, no', () => {
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision() }))).toBe(true)
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision({ confirmed: { id: 'u2', name: 'Beto' } }) }))).toBe(false)
  })

  it('descartar una propuesta no coincide; descartar un paso sin propuesta sí', () => {
    const unknown = decision({ outcome: 'unknown', confirmed: null })
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: unknown }))).toBe(false)
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: unknown }, { reason: 'low_score', matched: null }))).toBe(true)
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: unknown }, { reason: 'no_frames', matched: null }))).toBe(true)
  })

  it('confirmar a alguien cuando no hubo propuesta no coincide', () => {
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision() }, { reason: 'low_margin', matched: null }))).toBe(false)
  })

  it('sin revisar, inutilizable o con una persona suprimida no se puede saber', () => {
    expect(reviewAgreesWithProposal(makeFaceReviewItem())).toBeNull()
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision({ outcome: 'unusable', confirmed: null }) }))).toBeNull()
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision({ confirmed: null }) }))).toBeNull()
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision() }, { reason: 'identified', matched: null }))).toBeNull()
  })

  it('traduce la coincidencia a una etiqueta', () => {
    expect(reviewAgreement(makeFaceReviewItem({ review: decision() }))).toBe('agrees')
    expect(reviewAgreement(makeFaceReviewItem({ review: decision({ confirmed: { id: 'u2', name: 'B' } }) }))).toBe('disagrees')
    expect(reviewAgreement(makeFaceReviewItem())).toBe('undetermined')
    expect(agreementLabel('agrees')).not.toBe(agreementLabel('disagrees'))
  })
})

describe('validateFaceReviewDraft', () => {
  it('sin decisión pide elegir una', () => {
    expect(validateFaceReviewDraft({ outcome: null, userId: 'u1' })).toEqual({ ok: false, field: 'outcome', error: FORM_ERRORS.outcomeRequired })
  })

  it('una decisión fuera del contrato se rechaza', () => {
    expect(validateFaceReviewDraft({ outcome: 'maybe' as never, userId: null })).toMatchObject({ ok: false, field: 'outcome', error: FORM_ERRORS.invalidOutcome })
  })

  it('confirmed exige persona (también si es solo espacios)', () => {
    expect(validateFaceReviewDraft({ outcome: 'confirmed', userId: null })).toEqual({ ok: false, field: 'userId', error: FORM_ERRORS.personRequired })
    expect(validateFaceReviewDraft({ outcome: 'confirmed', userId: '   ' })).toMatchObject({ ok: false, field: 'userId' })
    expect(validateFaceReviewDraft({ outcome: 'confirmed', userId: ' u1 ' })).toEqual({ ok: true, value: { outcome: 'confirmed', userId: 'u1' } })
  })

  it('unknown y unusable no llevan persona aunque el borrador la traiga', () => {
    expect(validateFaceReviewDraft({ outcome: 'unknown', userId: 'u1' })).toEqual({ ok: true, value: { outcome: 'unknown' } })
    expect(validateFaceReviewDraft({ outcome: 'unusable', userId: null })).toEqual({ ok: true, value: { outcome: 'unusable' } })
  })

  it('el borrador inicial propone a la persona del sistema, o parte de la revisión existente', () => {
    expect(defaultFaceReviewDraft(makeFaceReviewItem())).toEqual({ outcome: null, userId: 'u1' })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({}, { reason: 'low_score', matched: null }))).toEqual({ outcome: null, userId: null })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({ review: decision({ outcome: 'unknown', confirmed: null }) }))).toEqual({ outcome: 'unknown', userId: null })
  })
})

describe('formato', () => {
  it('el parecido va como porcentaje con un decimal y coma', () => {
    expect(formatSimilarity(0.623)).toBe('62,3\u00a0%')
    expect(formatSimilarity(0.5)).toBe('50,0\u00a0%')
    expect(formatSimilarity(0)).toBe('0,0\u00a0%')
    expect(formatSimilarity(1)).toBe('100,0\u00a0%')
    expect(formatSimilarity(0.0004)).toBe('0,0\u00a0%')
  })

  it('un parecido ausente o inválido no inventa un valor', () => {
    for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(formatSimilarity(value)).toBe(NO_VALUE)
    expect(formatThreshold(null)).toBe(NO_VALUE)
  })

  it('el umbral lleva dos decimales y coma', () => {
    expect(formatThreshold(0.4)).toBe('0,40')
    expect(formatThreshold(0.155)).toMatch(/^0,1[56]$/)
  })

  it('describe cada tramo de la distribución', () => {
    expect(describeScoreBucket({ from: null, to: 0.15 })).toBe('menos de 0,15')
    expect(describeScoreBucket({ from: 0.15, to: 0.2 })).toBe('0,15 a 0,20')
    expect(describeScoreBucket({ from: 0.6, to: null })).toBe('0,60 o más')
    expect(describeScoreBucket({ from: null, to: null })).toBe(NO_VALUE)
  })

  it('la parte de cada tramo se calcula sobre los pasos con parecido y no divide por cero', () => {
    const shares = distributionShares({ total: 5, withoutScore: 1, buckets: [{ from: null, to: 0.15, count: 1 }, { from: 0.15, to: 0.2, count: 3 }] })
    expect(shares.map((entry) => entry.share)).toEqual([0.25, 0.75])
    expect(distributionShares({ total: 2, withoutScore: 2, buckets: [{ from: null, to: 0.15, count: 0 }] })[0].share).toBe(0)
  })
})

describe('imágenes', () => {
  it('reutiliza las lecturas del paso peatonal y respeta las banderas', () => {
    expect(faceReviewImagePaths({ passageId: 'p 1', hasFace: true, hasSnapshot: true })).toEqual({
      face: '/pedestrian-passages/p%201/face',
      snapshot: '/pedestrian-passages/p%201/snapshot',
    })
    expect(faceReviewImagePaths({ passageId: 'p1', hasFace: false, hasSnapshot: false })).toEqual({ face: null, snapshot: null })
  })
})

describe('métricas', () => {
  it('una tasa lleva su denominador y no divide por cero', () => {
    expect(makeRate(3, 4)).toEqual({ numerator: 3, denominator: 4, rate: 0.75, percent: '75,0\u00a0%' })
    expect(makeRate(0, 0)).toEqual({ numerator: 0, denominator: 0, rate: null, percent: NO_VALUE })
    expect(makeRate(1, Number.NaN).rate).toBeNull()
    expect(makeRate(0, 5).rate).toBe(0)
  })

  it('resume con cada tasa sobre su propio denominador', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire())!
    const summary = summarizeFaceReviewMetrics(metrics)
    // correctas 4, equivocadas 1, falsas 1, omitidas 1, desconocidos bien dejados 1
    expect(summary.precision).toMatchObject({ numerator: 4, denominator: 6 })
    expect(summary.recall).toMatchObject({ numerator: 4, denominator: 6 })
    expect(summary.falseAcceptance).toMatchObject({ numerator: 1, denominator: 2, rate: 0.5 })
    expect(summary.reviewedShare).toMatchObject({ numerator: 10, denominator: 12 })
    expect(summary.hasData).toBe(true)
    expect(summary.partial).toBe(false)
  })

  it('sin revisiones todo queda sin datos y sin NaN', () => {
    const empty = parseFaceReviewMetrics({})!
    const summary = summarizeFaceReviewMetrics(empty)
    for (const rate of [summary.precision, summary.recall, summary.falseAcceptance, summary.reviewedShare]) {
      expect(rate.rate).toBeNull()
      expect(rate.percent).toBe(NO_VALUE)
      expect(rate.denominator).toBe(0)
    }
    expect(summary.hasData).toBe(false)
  })

  it('avisa si el cálculo es parcial', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire({ truncated: true }))!
    expect(summarizeFaceReviewMetrics(metrics).partial).toBe(true)
  })
})

describe('readThresholdSweep', () => {
  it('ordena por umbral y calcula aciertos, errores evitados y aciertos perdidos', () => {
    const readings = readThresholdSweep([
      { threshold: 0.5, stillAccepted: 4, stillAcceptedCorrect: 3, stillAcceptedIncorrect: 1, noLongerAccepted: 2, noLongerAcceptedWereCorrect: 1 },
      { threshold: 0.4, stillAccepted: 6, stillAcceptedCorrect: 4, stillAcceptedIncorrect: 2, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 },
    ])
    expect(readings.map((row) => row.thresholdText)).toEqual(['0,40', '0,50'])
    expect(readings[0]).toMatchObject({ stillAccepted: 6, correctLost: 0, errorsAvoided: 0 })
    expect(readings[0].precision).toMatchObject({ numerator: 4, denominator: 6 })
    expect(readings[1]).toMatchObject({ stillAccepted: 4, correctLost: 1, errorsAvoided: 1 })
    expect(readings[1].precision.rate).toBe(0.75)
    expect(readings[1].correctKept).toMatchObject({ numerator: 3, denominator: 4 })
  })

  it('un umbral que no deja nada aceptado no divide por cero', () => {
    const [row] = readThresholdSweep([{ threshold: 0.6, stillAccepted: 0, stillAcceptedCorrect: 0, stillAcceptedIncorrect: 0, noLongerAccepted: 5, noLongerAcceptedWereCorrect: 5 }])
    expect(row.precision.rate).toBeNull()
    expect(row.correctKept).toMatchObject({ numerator: 0, denominator: 5, rate: 0 })
    expect(row.errorsAvoided).toBe(0)
  })

  it('una tabla vacía da una lectura vacía y no modifica la entrada', () => {
    expect(readThresholdSweep([])).toEqual([])
    const rows = [
      { threshold: 0.6, stillAccepted: 1, stillAcceptedCorrect: 1, stillAcceptedIncorrect: 0, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 },
      { threshold: 0.4, stillAccepted: 1, stillAcceptedCorrect: 1, stillAcceptedIncorrect: 0, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 },
    ]
    readThresholdSweep(rows)
    expect(rows[0].threshold).toBe(0.6)
  })
})

describe('duplicados', () => {
  it('avisa de cada recorte', () => {
    expect(duplicatesNotices({ peopleTruncated: false, pairsTruncated: false })).toEqual([])
    expect(duplicatesNotices({ peopleTruncated: true, pairsTruncated: true })).toHaveLength(2)
    expect(duplicatesNotices({ peopleTruncated: false, pairsTruncated: true })).toHaveLength(1)
  })
})
