import { describe, expect, it } from 'vitest'
import { HIDDEN_IDENTIFICATION, makeFaceReviewItem, makeFaceReviewMetricsWire, makeFaceReviewPerson } from '@/test/faceReviewFixtures'
import { FACE_REVIEW_REASONS, parseFaceReviewMetrics } from '@/types/faceReview'
import type { FaceReviewDecision, FaceReviewReason } from '@/types/faceReview'
import {
  MIN_RELIABLE_SAMPLE,
  agreementLabel,
  canFilterByReason,
  canSearchPeople,
  classificationLabel,
  classifyIdentification,
  defaultFaceReviewDraft,
  describeReviewPerson,
  describeScoreBucket,
  distributionShares,
  duplicatePairHouseholds,
  duplicatesNotices,
  bestShotPosition,
  faceReviewAggregationLabel,
  faceReviewImagePaths,
  faceReviewShotPath,
  formatShotOffset,
  formatShotQuality,
  faceReviewReasonExplanation,
  faceReviewReasonLabel,
  faceReviewStatus,
  formatSimilarity,
  formatThreshold,
  isBlindReview,
  isProposalHidden,
  makeRate,
  normalizePeopleSearch,
  peopleSearchHint,
  readThresholdSweep,
  reviewAgreement,
  reviewAgreesWithProposal,
  summarizeFaceReviewMetrics,
  validateFaceReviewDraft,
} from './faceReview'
import { BLIND_REVIEW, CLASSIFICATION_LABELS, FORM_ERRORS, NO_VALUE, PEOPLE_SEARCH, REASON_EXPLANATIONS, REASON_LABELS, SMALL_SAMPLE_NOTICE } from './faceReviewMessages'

const decision = (overrides: Partial<FaceReviewDecision> = {}): FaceReviewDecision => ({
  outcome: 'confirmed',
  confirmed: { id: 'u1', name: 'Ana Pérez', unit: null, family: null },
  reviewedBy: { id: 'admin-1', name: 'Admin' },
  reviewedAt: '2026-12-10T12:00:00.000Z',
  proposalSeen: true,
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

  it('un motivo null (propuesta oculta) cae en el texto de motivo no reconocido, no revienta', () => {
    expect(faceReviewReasonLabel(null)).toBe(REASON_LABELS.unknown)
    expect(faceReviewReasonExplanation(null)).toBe(REASON_EXPLANATIONS.unknown)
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

  it('con la propuesta oculta es "hidden": nunca "sin propuesta" ni "no identificado"', () => {
    const hidden = makeFaceReviewItem({}, HIDDEN_IDENTIFICATION)
    expect(classifyIdentification(hidden)).toBe('hidden')
    expect(classificationLabel('hidden')).toBe(CLASSIFICATION_LABELS.hidden)
    expect(classificationLabel('hidden')).not.toBe(classificationLabel('unidentified'))
  })
})

describe('isProposalHidden', () => {
  it('lee proposalHidden', () => {
    expect(isProposalHidden(makeFaceReviewItem({}, HIDDEN_IDENTIFICATION))).toBe(true)
    expect(isProposalHidden(makeFaceReviewItem())).toBe(false)
  })

  it('matched null con la propuesta oculta no es "nadie"; sin ocultar sí puede serlo', () => {
    expect(isProposalHidden(makeFaceReviewItem({}, { matched: null, proposalHidden: false, reason: 'low_score' }))).toBe(false)
    expect(isProposalHidden(makeFaceReviewItem({}, { matched: null, proposalHidden: true, reason: null }))).toBe(true)
  })
})

describe('isBlindReview', () => {
  it('es a ciegas solo con una revisión guardada con proposalSeen false', () => {
    expect(isBlindReview(makeFaceReviewItem({ review: decision({ proposalSeen: false }) }))).toBe(true)
    expect(isBlindReview(makeFaceReviewItem({ review: decision({ proposalSeen: true }) }))).toBe(false)
    expect(isBlindReview(makeFaceReviewItem())).toBe(false)
  })
})

describe('estado de la revisión y coincidencia', () => {
  it('pendiente o con la decisión', () => {
    expect(faceReviewStatus(makeFaceReviewItem())).toBe('pending')
    expect(faceReviewStatus(makeFaceReviewItem({ review: decision({ outcome: 'unusable', confirmed: null }) }))).toBe('unusable')
  })

  it('confirmar a la misma persona propuesta coincide; a otra, no', () => {
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision() }))).toBe(true)
    expect(reviewAgreesWithProposal(makeFaceReviewItem({ review: decision({ confirmed: { id: 'u2', name: 'Beto', unit: null, family: null } }) }))).toBe(false)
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

  it('con la propuesta oculta no se puede comparar: undetermined, nunca "distinta"', () => {
    const hiddenReviewed = makeFaceReviewItem({ review: decision({ outcome: 'unknown', confirmed: null }) }, HIDDEN_IDENTIFICATION)
    expect(reviewAgreesWithProposal(hiddenReviewed)).toBeNull()
    expect(reviewAgreement(hiddenReviewed)).toBe('undetermined')
    expect(reviewAgreement(makeFaceReviewItem({ review: decision() }, HIDDEN_IDENTIFICATION))).toBe('undetermined')
  })

  it('traduce la coincidencia a una etiqueta', () => {
    expect(reviewAgreement(makeFaceReviewItem({ review: decision() }))).toBe('agrees')
    expect(reviewAgreement(makeFaceReviewItem({ review: decision({ confirmed: { id: 'u2', name: 'B', unit: null, family: null } }) }))).toBe('disagrees')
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

  it('el borrador inicial de un pendiente es vacío (nunca la persona propuesta), o parte de la revisión existente', () => {
    expect(defaultFaceReviewDraft(makeFaceReviewItem())).toEqual({ outcome: null, userId: null })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({}, { reason: 'low_score', matched: null }))).toEqual({ outcome: null, userId: null })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({ review: decision({ outcome: 'unknown', confirmed: null }) }))).toEqual({ outcome: 'unknown', userId: null })
  })

  it('pendiente con la propuesta oculta o revelada: vacío', () => {
    expect(defaultFaceReviewDraft(makeFaceReviewItem({}, HIDDEN_IDENTIFICATION))).toEqual({ outcome: null, userId: null })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({}, { matched: { id: 'u7', name: 'Beto' }, reason: 'identified' }))).toEqual({ outcome: null, userId: null })
  })

  it('revisado: parte de la decisión anterior, no de la propuesta', () => {
    const proposed = { matched: { id: 'u7', name: 'Beto' }, reason: 'identified' as const }
    expect(defaultFaceReviewDraft(makeFaceReviewItem({ review: decision({ confirmed: { id: 'u2', name: 'Cata', unit: null, family: null } }) }, proposed))).toEqual({ outcome: 'confirmed', userId: 'u2' })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({ review: decision({ outcome: 'unknown', confirmed: null }) }, proposed))).toEqual({ outcome: 'unknown', userId: null })
    expect(defaultFaceReviewDraft(makeFaceReviewItem({ review: decision({ outcome: 'unusable', confirmed: null }) }, proposed))).toEqual({ outcome: 'unusable', userId: null })
  })
})

describe('canFilterByReason', () => {
  it('solo con revisados', () => {
    expect(canFilterByReason(true)).toBe(true)
    expect(canFilterByReason(false)).toBe(false)
    expect(canFilterByReason(null)).toBe(false)
    expect(canFilterByReason(undefined)).toBe(false)
  })
})

describe('buscador de personas', () => {
  it('normaliza: recorta y limita a 80 caracteres', () => {
    expect(normalizePeopleSearch('  Ana Pérez  ')).toBe('Ana Pérez')
    expect(normalizePeopleSearch('a'.repeat(100))).toHaveLength(80)
    expect(normalizePeopleSearch(`${'a'.repeat(79)} bbb`)).toBe('a'.repeat(79))
    expect(normalizePeopleSearch('   ')).toBe('')
  })

  it('busca con 2 o más caracteres tras recortar', () => {
    expect(canSearchPeople('')).toBe(false)
    expect(canSearchPeople(' a ')).toBe(false)
    expect(canSearchPeople('an')).toBe(true)
    expect(canSearchPeople(' an ')).toBe(true)
    expect(canSearchPeople('a b')).toBe(true)
  })

  it('avisa del mínimo solo cuando hay algo escrito que no alcanza', () => {
    expect(peopleSearchHint('')).toBeNull()
    expect(peopleSearchHint('   ')).toBeNull()
    expect(peopleSearchHint('a')).toBe(PEOPLE_SEARCH.minChars)
    expect(peopleSearchHint('an')).toBeNull()
  })

  it('describe a la persona con su casa y su familia, tolerando nulos', () => {
    expect(describeReviewPerson(makeFaceReviewPerson())).toBe('Casa 12 · Familia Pérez')
    expect(describeReviewPerson(makeFaceReviewPerson({ family: null }))).toBe('Casa 12')
    expect(describeReviewPerson(makeFaceReviewPerson({ unit: null }))).toBe('Familia Pérez')
    expect(describeReviewPerson(makeFaceReviewPerson({ unit: null, family: null }))).toBeNull()
    expect(describeReviewPerson(makeFaceReviewPerson({ unit: { id: 'u', identifier: 'A-101' }, family: { id: 'f', name: '  ' } }))).toBe('A-101')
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

  it('lleva el conteo de revisiones a ciegas y si las tasas cuentan solo esas', () => {
    const all = summarizeFaceReviewMetrics(parseFaceReviewMetrics(makeFaceReviewMetricsWire())!)
    expect(all).toMatchObject({ blindReviewed: 6, blind: false, evaluated: 8 })
    const blind = summarizeFaceReviewMetrics(parseFaceReviewMetrics(makeFaceReviewMetricsWire({ blind: true }))!)
    expect(blind.blind).toBe(true)
  })

  it('avisa si el cálculo es parcial', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire({ truncated: true }))!
    expect(summarizeFaceReviewMetrics(metrics).partial).toBe(true)
  })
})

describe('muestra pequeña', () => {
  const withEvaluated = (evaluated: number) =>
    summarizeFaceReviewMetrics(parseFaceReviewMetrics(makeFaceReviewMetricsWire({ results: { ...(makeFaceReviewMetricsWire().results as object), evaluated } }))!)

  it('el mínimo es 30 y el texto lo dice', () => {
    expect(MIN_RELIABLE_SAMPLE).toBe(30)
    expect(SMALL_SAMPLE_NOTICE).toContain('30')
  })

  it('29 es muestra pequeña y 30 no', () => {
    expect(withEvaluated(29).isSmallSample).toBe(true)
    expect(withEvaluated(30).isSmallSample).toBe(false)
    expect(withEvaluated(31).isSmallSample).toBe(false)
    expect(withEvaluated(1).isSmallSample).toBe(true)
  })

  it('sin datos no es "muestra pequeña": ahí va el aviso de que no hay datos', () => {
    const empty = withEvaluated(0)
    expect(empty.hasData).toBe(false)
    expect(empty.isSmallSample).toBe(false)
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

describe('duplicatePairHouseholds', () => {
  const account = (id: string, unit: string | null, family: string | null) => ({
    id,
    name: id,
    unit: unit ? { id: unit, identifier: unit } : null,
    family: family ? { id: family, name: family } : null,
  })

  it('misma familia o misma unidad es el mismo hogar', () => {
    expect(duplicatePairHouseholds({ a: account('a', 'u1', 'f1'), b: account('b', 'u2', 'f1') })).toEqual({ sameHousehold: true, sameFamily: true, sameUnit: false })
    expect(duplicatePairHouseholds({ a: account('a', 'u1', 'f1'), b: account('b', 'u1', 'f2') })).toEqual({ sameHousehold: true, sameFamily: false, sameUnit: true })
  })

  it('casas y familias distintas, o sin dato, no son el mismo hogar', () => {
    expect(duplicatePairHouseholds({ a: account('a', 'u1', 'f1'), b: account('b', 'u2', 'f2') }).sameHousehold).toBe(false)
    expect(duplicatePairHouseholds({ a: account('a', null, null), b: account('b', null, null) }).sameHousehold).toBe(false)
    expect(duplicatePairHouseholds({ a: account('a', 'u1', null), b: account('b', null, 'f1') }).sameHousehold).toBe(false)
  })
})

describe('textos de la revisión a ciegas', () => {
  it('dicen lo acordado, sin prometer efectos', () => {
    expect(BLIND_REVIEW.hidden).toBe('El sistema ya comparó este rostro; su propuesta se muestra después de que decidas.')
    expect(BLIND_REVIEW.revealConsequence).toBe('Si la ves antes de decidir, esta revisión no contará como hecha a ciegas.')
    expect(BLIND_REVIEW.correctionNotice).toBe('Si cambias la decisión, esta revisión dejará de contar como a ciegas.')
    expect(PEOPLE_SEARCH.noResults).toContain('Solo aparecen personas con su rostro registrado')
  })
})

describe('duplicados', () => {
  it('avisa de cada recorte', () => {
    expect(duplicatesNotices({ peopleTruncated: false, pairsTruncated: false })).toEqual([])
    expect(duplicatesNotices({ peopleTruncated: true, pairsTruncated: true })).toHaveLength(2)
    expect(duplicatesNotices({ peopleTruncated: false, pairsTruncated: true })).toHaveLength(1)
  })
})

describe('recortes del paso', () => {
  it('la ruta del recorte codifica el paso y agrega el condominio solo si se indica', () => {
    expect(faceReviewShotPath('p 1', 2)).toBe('/biometrics/review/passages/p%201/shots/2')
    expect(faceReviewShotPath('p1', 0, 'org 1')).toBe('/biometrics/review/passages/p1/shots/0?organizationId=org%201')
  })

  it('la calidad se muestra en porcentaje entero y se acota a 0..100', () => {
    expect(formatShotQuality(0.623)).toBe('62\u00a0%')
    expect(formatShotQuality(1.4)).toBe('100\u00a0%')
    expect(formatShotQuality(-1)).toBe('0\u00a0%')
    expect(formatShotQuality(Number.NaN)).toBe(NO_VALUE)
  })

  it('el momento respecto del cruce usa signo menos real y coma', () => {
    expect(formatShotOffset(-0.4)).toBe('\u22120,4\u00a0s')
    expect(formatShotOffset(0.26)).toBe('+0,3\u00a0s')
    expect(formatShotOffset(0)).toBe('0,0\u00a0s')
    expect(formatShotOffset(-0.01)).toBe('0,0\u00a0s')
    expect(formatShotOffset(null)).toBe(NO_VALUE)
  })

  it('nombra la combinación y devuelve null si no se informó', () => {
    expect(faceReviewAggregationLabel('topk')).toBe('Combinación de los mejores recortes')
    expect(faceReviewAggregationLabel('vote')).toBe('Votación entre los recortes')
    expect(faceReviewAggregationLabel('mean')).toBe('Promedio de los recortes')
    expect(faceReviewAggregationLabel(null)).toBeNull()
  })

  describe('bestShotPosition', () => {
    const shots = [
      { position: 0, quality: 0.5 },
      { position: 1, quality: 0.9 },
      { position: 2, quality: 0.7 },
    ]
    const person = (id: string) => ({ id, name: id })

    it('sin recortes no hay mejor', () => {
      expect(bestShotPosition([], null, null)).toBeNull()
    })

    it('sin puntajes elige la mejor calidad (no revela la propuesta)', () => {
      expect(bestShotPosition(shots, null, null)).toEqual({ position: 1, basis: 'quality' })
    })

    it('con puntajes elige el más parecido a la persona propuesta', () => {
      const crops = [
        { position: 0, top1User: person('u2'), top1: 0.9, top2: 0.1 },
        { position: 1, top1User: person('u1'), top1: 0.5, top2: 0.1 },
        { position: 2, top1User: person('u1'), top1: 0.6, top2: 0.1 },
      ]
      expect(bestShotPosition(shots, crops, 'u1')).toEqual({ position: 2, basis: 'similarity' })
    })

    it('sin propuesta elige el más parecido de todos; en empate gana el primero', () => {
      const crops = [
        { position: 0, top1User: person('u2'), top1: 0.6, top2: null },
        { position: 1, top1User: person('u1'), top1: 0.6, top2: null },
      ]
      expect(bestShotPosition(shots, crops, null)).toEqual({ position: 0, basis: 'similarity' })
    })

    it('ignora puntajes nulos y crops de recortes que ya no existen; sin nada útil vuelve a la calidad', () => {
      const crops = [
        { position: 0, top1User: null, top1: null, top2: null },
        { position: 4, top1User: person('u1'), top1: 0.99, top2: null },
      ]
      expect(bestShotPosition(shots, crops, 'u1')).toEqual({ position: 1, basis: 'quality' })
    })
  })
})
