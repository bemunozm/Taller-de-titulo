import { describe, expect, it } from 'vitest'
import { makeFaceReviewDecisionWire, makeFaceReviewItemWire, makeFaceReviewMetricsWire } from '@/test/faceReviewFixtures'
import {
  parseFaceDuplicates,
  parseFaceReviewItem,
  parseFaceReviewMetrics,
  parseFaceReviewPage,
  toFaceReviewReason,
} from './faceReview'

const FALLBACK = { page: 1, limit: 25 }

describe('parseFaceReviewItem', () => {
  it('lee un paso identificado y pendiente', () => {
    const item = parseFaceReviewItem(makeFaceReviewItemWire())
    expect(item).toMatchObject({
      passageId: 'p1',
      cameraName: 'Acceso peatonal',
      direction: 'entry',
      hasFace: true,
      hasSnapshot: true,
      review: null,
      identification: { matched: { id: 'u1', name: 'Ana Pérez' }, score: 0.62, margin: 0.21, votes: 5, frames: 7, reason: 'identified', threshold: 0.4, minMargin: 0.05 },
    })
  })

  it('lee una revisión confirmada', () => {
    const item = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire() }))
    expect(item?.review).toEqual({
      outcome: 'confirmed',
      confirmed: { id: 'u1', name: 'Ana Pérez' },
      reviewedBy: { id: 'admin-1', name: 'Admin' },
      reviewedAt: '2026-12-10T12:00:00.000Z',
    })
  })

  it('un motivo desconocido cae en unknown', () => {
    const wire = makeFaceReviewItemWire()
    const item = parseFaceReviewItem({ ...wire, identification: { ...(wire.identification as object), reason: 'cosmic_rays' } })
    expect(item?.identification.reason).toBe('unknown')
    expect(toFaceReviewReason(undefined)).toBe('unknown')
    // Motivo retirado del contrato: si llegara de un backend anterior, se lee como desconocido.
    expect(toFaceReviewReason('subject_not_enrolled')).toBe('unknown')
    expect(toFaceReviewReason('low_margin')).toBe('low_margin')
  })

  it('los números ausentes quedan en null (o 0 si son conteos) y matched null se respeta', () => {
    const item = parseFaceReviewItem(
      makeFaceReviewItemWire({
        cameraName: null,
        identification: { matched: null, reason: 'no_frames', model: 'm', createdAt: '2026-12-10T10:00:01Z' },
      }),
    )
    expect(item?.cameraName).toBeNull()
    expect(item?.identification).toMatchObject({ matched: null, score: null, margin: null, votes: 0, frames: 0, threshold: null, minMargin: null })
  })

  it('una persona ilegible queda en null, no descarta la fila', () => {
    const wire = makeFaceReviewItemWire()
    const item = parseFaceReviewItem({ ...wire, identification: { ...(wire.identification as object), matched: { name: 'sin id' } } })
    expect(item?.identification.matched).toBeNull()
  })

  it('descarta lo ilegible: sin id, sentido desconocido, sin identificación, revisión que no se entiende o ausente', () => {
    expect(parseFaceReviewItem(null)).toBeNull()
    expect(parseFaceReviewItem('x')).toBeNull()
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ passageId: '' }))).toBeNull()
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ direction: 'sideways' }))).toBeNull()
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ identification: null }))).toBeNull()
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ outcome: 'maybe' }) }))).toBeNull()
    const withoutReview = makeFaceReviewItemWire()
    delete withoutReview.review
    expect(parseFaceReviewItem(withoutReview)).toBeNull()
  })

  it('las banderas de imagen ausentes son false', () => {
    const item = parseFaceReviewItem(makeFaceReviewItemWire({ hasFace: undefined, hasSnapshot: 'sí' }))
    expect(item).toMatchObject({ hasFace: false, hasSnapshot: false })
  })
})

describe('parseFaceReviewPage', () => {
  it('descarta las filas ilegibles y conserva el total', () => {
    const page = parseFaceReviewPage(
      { items: [makeFaceReviewItemWire(), { passageId: 'x' }, makeFaceReviewItemWire({ passageId: 'p2' })], total: 40, page: 2, limit: 10 },
      FALLBACK,
    )
    expect(page.items.map((item) => item.passageId)).toEqual(['p1', 'p2'])
    expect(page).toMatchObject({ total: 40, page: 2, limit: 10 })
  })

  it('una respuesta vacía o rara cae en una página vacía con los valores pedidos', () => {
    expect(parseFaceReviewPage(null, { page: 3, limit: 50 })).toEqual({ items: [], total: 0, page: 3, limit: 50 })
    expect(parseFaceReviewPage({ items: 'x', total: 'y', page: 0, limit: -1 }, FALLBACK)).toEqual({ items: [], total: 0, page: 1, limit: 25 })
  })
})

describe('parseFaceReviewMetrics', () => {
  it('lee la respuesta completa', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire())
    expect(metrics?.totals).toEqual({ identifications: 12, reviewed: 10, pending: 2 })
    expect(metrics?.results.correctIdentifications).toBe(4)
    expect(metrics?.results.unidentifiedScores.registered.buckets).toEqual([
      { from: null, to: 0.15, count: 1 },
      { from: 0.15, to: 0.2, count: 1 },
      { from: 0.6, to: null, count: 0 },
    ])
    expect(metrics?.thresholdSweep).toHaveLength(2)
    expect(metrics?.truncated).toBe(false)
    expect(metrics?.sweepNote).toBe('El barrido solo puede subir el umbral.')
  })

  it('lo ausente queda en 0, vacío o false; una fila de barrido o un tramo ilegibles se descartan', () => {
    const metrics = parseFaceReviewMetrics({
      from: '2026-12-01T00:00:00Z',
      results: { unidentifiedScores: { registered: { buckets: [{ from: 0.1, to: 0.2, count: 'x' }, 'raro'] } } },
      thresholdSweep: [{ threshold: 'x' }, { threshold: 0.4, stillAccepted: 2 }],
      truncated: 'si',
    })
    expect(metrics).toMatchObject({
      from: '2026-12-01T00:00:00Z',
      to: null,
      totals: { identifications: 0, reviewed: 0, pending: 0 },
      sweepNote: '',
      truncated: false,
      results: { evaluated: 0, missed: 0, unidentifiedScores: { unknown: { total: 0, withoutScore: 0, buckets: [] } } },
    })
    expect(metrics?.results.unidentifiedScores.registered.buckets).toEqual([{ from: 0.1, to: 0.2, count: 0 }])
    expect(metrics?.thresholdSweep).toEqual([{ threshold: 0.4, stillAccepted: 2, stillAcceptedCorrect: 0, stillAcceptedIncorrect: 0, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 }])
  })

  it('una respuesta que no es un objeto no es un resultado', () => {
    expect(parseFaceReviewMetrics(null)).toBeNull()
    expect(parseFaceReviewMetrics([])).toBeNull()
  })
})

describe('parseFaceDuplicates', () => {
  it('lee los pares y los avisos de recorte', () => {
    const duplicates = parseFaceDuplicates({
      items: [{ a: { id: 'a', name: 'Ana' }, b: { id: 'b', name: 'Beto' }, similarity: 0.7 }, { a: { id: 'c' }, b: { id: 'd', name: 'D' }, similarity: 0.9 }],
      minSimilarity: 0.55,
      peopleCompared: 12,
      peopleTruncated: true,
      pairsTruncated: false,
    })
    expect(duplicates).toEqual({
      items: [{ a: { id: 'a', name: 'Ana' }, b: { id: 'b', name: 'Beto' }, similarity: 0.7 }, { a: { id: 'c', name: '' }, b: { id: 'd', name: 'D' }, similarity: 0.9 }],
      minSimilarity: 0.55,
      peopleCompared: 12,
      peopleTruncated: true,
      pairsTruncated: false,
    })
  })

  it('descarta pares sin parecido y tolera lo ausente', () => {
    expect(parseFaceDuplicates({ items: [{ a: { id: 'a' }, b: { id: 'b' } }] })).toEqual({
      items: [],
      minSimilarity: null,
      peopleCompared: 0,
      peopleTruncated: false,
      pairsTruncated: false,
    })
    expect(parseFaceDuplicates('x')).toBeNull()
  })
})
