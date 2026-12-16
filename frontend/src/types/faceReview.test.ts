import { describe, expect, it } from 'vitest'
import {
  makeFaceCropWire,
  makeFaceReviewConfirmedPersonWire,
  makeFaceReviewDecisionWire,
  makeFaceReviewItemWire,
  makeFaceReviewLatestConfigWire,
  makeFaceReviewMetricsWire,
  makeFaceReviewPersonWire,
  makeFaceReviewProposalWire,
  makeFaceShotWire,
  makeHiddenFaceReviewItemWire,
  makeHiddenIdentificationWire,
} from '@/test/faceReviewFixtures'
import {
  FACE_REVIEW_PEOPLE_DEFAULT_LIMIT,
  FACE_REVIEW_PEOPLE_MAX_LIMIT,
  FACE_REVIEW_PEOPLE_MAX_SEARCH,
  FACE_REVIEW_PEOPLE_MIN_SEARCH,
  parseFaceDuplicates,
  parseFaceReviewItem,
  parseFaceReviewMetrics,
  parseFaceReviewPage,
  parseFaceReviewPeople,
  parseFaceReviewProposal,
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
      identification: { matched: { id: 'u1', name: 'Ana Pérez' }, score: 0.62, margin: 0.21, votes: 5, frames: 7, reason: 'identified', proposalHidden: false, threshold: 0.4, minMargin: 0.05 },
    })
  })

  it('un paso pendiente con la propuesta oculta deja en null todo lo que la revelaría', () => {
    const item = parseFaceReviewItem(makeHiddenFaceReviewItemWire())
    expect(item?.identification).toEqual({
      matched: null,
      score: null,
      margin: null,
      votes: null,
      frames: null,
      reason: null,
      proposalHidden: true,
      model: 'face-model',
      threshold: 0.4,
      minMargin: 0.05,
      createdAt: '2026-12-10T10:00:01.000Z',
    })
    expect(item?.review).toBeNull()
  })

  it('con proposalHidden true ignora cualquier dato de propuesta que llegue de más', () => {
    const item = parseFaceReviewItem(
      makeHiddenFaceReviewItemWire({
        identification: makeHiddenIdentificationWire({ matched: { id: 'u9', name: 'Filtrada' }, score: 0.9, votes: 4, frames: 5, reason: 'identified' }),
      }),
    )
    expect(item?.identification).toMatchObject({ matched: null, score: null, votes: null, frames: null, reason: null, proposalHidden: true })
  })

  it('una propuesta revelada trae todo y proposalHidden false', () => {
    const item = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ proposalSeen: false }) }))
    expect(item?.identification).toMatchObject({ matched: { id: 'u1', name: 'Ana Pérez' }, votes: 5, frames: 7, reason: 'identified', proposalHidden: false })
    expect(item?.review?.proposalSeen).toBe(false)
  })

  describe('proposalHidden ausente o ilegible (backend desfasado): default seguro', () => {
    const withoutFlag = (value?: unknown) => {
      const identification = { ...(makeFaceReviewItemWire().identification as Record<string, unknown>) }
      if (value === undefined) delete identification.proposalHidden
      else identification.proposalHidden = value
      return identification
    }

    it('en un paso PENDIENTE se lee como oculta y no deja pasar nada de la propuesta', () => {
      for (const value of [undefined, 'si', 1, null]) {
        const item = parseFaceReviewItem(makeFaceReviewItemWire({ identification: withoutFlag(value) }))
        expect(item?.identification).toMatchObject({ proposalHidden: true, matched: null, score: null, margin: null, votes: null, frames: null, reason: null })
      }
    })

    it('en un paso ya REVISADO se lee como no oculta y conserva la propuesta', () => {
      for (const value of [undefined, 'si']) {
        const item = parseFaceReviewItem(makeFaceReviewItemWire({ identification: withoutFlag(value), review: makeFaceReviewDecisionWire() }))
        expect(item?.identification).toMatchObject({ proposalHidden: false, reason: 'identified', votes: 5, frames: 7, matched: { id: 'u1', name: 'Ana Pérez' } })
      }
    })

    it('un proposalHidden explícito manda sobre el default', () => {
      const shown = parseFaceReviewItem(makeFaceReviewItemWire({ identification: withoutFlag(false) }))
      expect(shown?.identification).toMatchObject({ proposalHidden: false, reason: 'identified' })
      const hiddenReviewed = parseFaceReviewItem(makeFaceReviewItemWire({ identification: withoutFlag(true), review: makeFaceReviewDecisionWire() }))
      expect(hiddenReviewed?.identification).toMatchObject({ proposalHidden: true, matched: null, reason: null })
    })
  })

  it('proposalSeen ausente o ilegible se lee como true (no cuenta como a ciegas)', () => {
    const missing = makeFaceReviewDecisionWire()
    delete missing.proposalSeen
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ review: missing }))?.review?.proposalSeen).toBe(true)
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ proposalSeen: 'no' }) }))?.review?.proposalSeen).toBe(true)
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ proposalSeen: false }) }))?.review?.proposalSeen).toBe(false)
  })

  it('sin votos ni cuadros (y no oculta) quedan en 0 y un motivo ausente en unknown', () => {
    const item = parseFaceReviewItem(makeFaceReviewItemWire({ identification: { matched: null, model: 'm', proposalHidden: false } }))
    expect(item?.identification).toMatchObject({ votes: 0, frames: 0, reason: 'unknown', proposalHidden: false })
  })

  it('lee una revisión confirmada', () => {
    const item = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire() }))
    expect(item?.review).toEqual({
      outcome: 'confirmed',
      confirmed: { id: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' } },
      reviewedBy: { id: 'admin-1', name: 'Admin' },
      reviewedAt: '2026-12-10T12:00:00.000Z',
      proposalSeen: true,
    })
  })

  it('review.confirmed sin unit ni family (backend anterior) o con ellos ilegibles los lee como null sin descartar al paso', () => {
    const legacy = makeFaceReviewConfirmedPersonWire()
    delete legacy.unit
    delete legacy.family
    const bad = makeFaceReviewConfirmedPersonWire({ unit: { id: 7 }, family: 'x' })
    const solo = makeFaceReviewConfirmedPersonWire({ unit: null, family: { id: 'fam-1', name: 'Familia Pérez' } })
    for (const confirmed of [legacy, bad]) {
      const item = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ confirmed }) }))
      expect(item?.review?.confirmed).toEqual({ id: 'u1', name: 'Ana Pérez', unit: null, family: null })
    }
    const item = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ confirmed: solo }) }))
    expect(item?.review?.confirmed).toEqual({ id: 'u1', name: 'Ana Pérez', unit: null, family: { id: 'fam-1', name: 'Familia Pérez' } })
  })

  it('review.confirmed sin id legible es null; sin confirmar sigue null', () => {
    const noId = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ confirmed: { name: 'Sin id' } }) }))
    expect(noId?.review?.confirmed).toBeNull()
    const none = parseFaceReviewItem(makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ outcome: 'unknown', confirmed: null }) }))
    expect(none?.review?.confirmed).toBeNull()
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
        identification: { matched: null, reason: 'no_frames', model: 'm', createdAt: '2026-12-10T10:00:01Z', proposalHidden: false },
      }),
    )
    expect(item?.cameraName).toBeNull()
    expect(item?.identification).toMatchObject({ matched: null, score: null, margin: null, votes: 0, frames: 0, threshold: null, minMargin: null, proposalHidden: false })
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
    expect(page).toMatchObject({ total: 40, page: 2, limit: 10, pendingCount: null })
  })

  it('lee pendingCount (también 0) y lo deja en null si falta o es inválido', () => {
    expect(parseFaceReviewPage({ items: [], pendingCount: 7 }, FALLBACK).pendingCount).toBe(7)
    expect(parseFaceReviewPage({ items: [], pendingCount: 0 }, FALLBACK).pendingCount).toBe(0)
    expect(parseFaceReviewPage({ items: [] }, FALLBACK).pendingCount).toBeNull()
    expect(parseFaceReviewPage({ items: [], pendingCount: -2 }, FALLBACK).pendingCount).toBeNull()
    expect(parseFaceReviewPage({ items: [], pendingCount: 'x' }, FALLBACK).pendingCount).toBeNull()
  })

  it('conserva los pasos ocultos del listado', () => {
    const page = parseFaceReviewPage({ items: [makeHiddenFaceReviewItemWire(), makeFaceReviewItemWire({ passageId: 'p2' })], total: 2, pendingCount: 2 }, FALLBACK)
    expect(page.items.map((item) => item.identification.proposalHidden)).toEqual([true, false])
  })

  it('una respuesta vacía o rara cae en una página vacía con los valores pedidos', () => {
    expect(parseFaceReviewPage(null, { page: 3, limit: 50 })).toEqual({ items: [], total: 0, page: 3, limit: 50, pendingCount: null })
    expect(parseFaceReviewPage({ items: 'x', total: 'y', page: 0, limit: -1 }, FALLBACK)).toEqual({ items: [], total: 0, page: 1, limit: 25, pendingCount: null })
  })
})

describe('parseFaceReviewMetrics', () => {
  it('lee la respuesta completa', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire())
    expect(metrics?.totals).toEqual({ identifications: 12, reviewed: 10, pending: 2, blindReviewed: 6 })
    expect(metrics?.blind).toBe(false)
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
      blind: false,
      totals: { identifications: 0, reviewed: 0, pending: 0, blindReviewed: 0 },
      sweepNote: '',
      latestConfig: null,
      truncated: false,
      results: { evaluated: 0, missed: 0, unidentifiedScores: { unknown: { total: 0, withoutScore: 0, buckets: [] } } },
    })
    expect(metrics?.results.unidentifiedScores.registered.buckets).toEqual([{ from: 0.1, to: 0.2, count: 0 }])
    expect(metrics?.thresholdSweep).toEqual([{ threshold: 0.4, stillAccepted: 2, stillAcceptedCorrect: 0, stillAcceptedIncorrect: 0, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 }])
  })

  it('lee latestConfig', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire())
    expect(metrics?.latestConfig).toEqual({ threshold: 0.45, minMargin: 0.06, model: 'face-model', usedAt: '2026-12-12T10:00:00.000Z' })
  })

  it('latestConfig null, ausente (backend anterior) o ilegible se lee como null', () => {
    expect(parseFaceReviewMetrics(makeFaceReviewMetricsWire({ latestConfig: null }))?.latestConfig).toBeNull()
    const legacy = makeFaceReviewMetricsWire()
    delete legacy.latestConfig
    expect(parseFaceReviewMetrics(legacy)?.latestConfig).toBeNull()
    for (const latestConfig of [
      'x',
      [],
      makeFaceReviewLatestConfigWire({ threshold: 'alto' }),
      makeFaceReviewLatestConfigWire({ minMargin: null }),
      makeFaceReviewLatestConfigWire({ model: 3 }),
      makeFaceReviewLatestConfigWire({ usedAt: undefined }),
      makeFaceReviewLatestConfigWire({ threshold: Number.POSITIVE_INFINITY }),
    ]) {
      const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire({ latestConfig }))
      expect(metrics?.latestConfig).toBeNull()
      expect(metrics?.totals.identifications).toBe(12)
    }
  })

  it('repite blind y blindReviewed', () => {
    const metrics = parseFaceReviewMetrics(makeFaceReviewMetricsWire({ blind: true, totals: { identifications: 12, reviewed: 10, pending: 2, blindReviewed: 4 } }))
    expect(metrics?.blind).toBe(true)
    expect(metrics?.totals.blindReviewed).toBe(4)
    expect(parseFaceReviewMetrics(makeFaceReviewMetricsWire({ blind: 'true' }))?.blind).toBe(false)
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
      items: [
        { a: { id: 'a', name: 'Ana', unit: null, family: null }, b: { id: 'b', name: 'Beto', unit: null, family: null }, similarity: 0.7 },
        { a: { id: 'c', name: '', unit: null, family: null }, b: { id: 'd', name: 'D', unit: null, family: null }, similarity: 0.9 },
      ],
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

describe('parseFaceDuplicates: casa y hogar', () => {
  it('lee la unidad y la familia de cada cuenta', () => {
    const duplicates = parseFaceDuplicates({
      items: [
        {
          a: { id: 'a', name: 'Ana', unit: { id: 'u-12', identifier: '12' }, family: { id: 'f-1', name: 'Familia Pérez' } },
          b: { id: 'b', name: 'Ana P.', unit: { id: 'u-12', identifier: '12' }, family: null },
          similarity: 0.8,
        },
      ],
    })
    expect(duplicates?.items[0].a).toEqual({ id: 'a', name: 'Ana', unit: { id: 'u-12', identifier: '12' }, family: { id: 'f-1', name: 'Familia Pérez' } })
    expect(duplicates?.items[0].b.family).toBeNull()
  })

  it('una unidad o familia ilegible queda en null sin descartar el par', () => {
    const duplicates = parseFaceDuplicates({ items: [{ a: { id: 'a', name: 'A', unit: 'x', family: { name: 'sin id' } }, b: { id: 'b', name: 'B' }, similarity: 0.7 }] })
    expect(duplicates?.items).toHaveLength(1)
    expect(duplicates?.items[0].a).toMatchObject({ unit: null, family: null })
  })
})

describe('parseFaceReviewProposal', () => {
  it('lee la propuesta completa', () => {
    expect(parseFaceReviewProposal(makeFaceReviewProposalWire())).toEqual({
      passageId: 'p1',
      aggregation: null,
      crops: null,
      matched: { id: 'u1', name: 'Ana Pérez' },
      score: 0.62,
      margin: 0.21,
      votes: 5,
      frames: 7,
      reason: 'identified',
      proposalSeenAt: '2026-12-10T11:00:00.000Z',
    })
  })

  it('una propuesta sin nadie (matched null) es una propuesta real: no hubo identificación', () => {
    const proposal = parseFaceReviewProposal(makeFaceReviewProposalWire({ matched: null, score: null, margin: null, reason: 'no_majority', votes: 2, frames: 7 }))
    expect(proposal).toMatchObject({ matched: null, score: null, reason: 'no_majority', votes: 2, frames: 7 })
  })

  it('proposalSeenAt null (revisado a ciegas) se respeta; lo ausente queda en null, 0 o unknown', () => {
    expect(parseFaceReviewProposal(makeFaceReviewProposalWire({ proposalSeenAt: null }))?.proposalSeenAt).toBeNull()
    expect(parseFaceReviewProposal({ passageId: 'p9' })).toEqual({
      passageId: 'p9',
      aggregation: null,
      crops: null,
      matched: null,
      score: null,
      margin: null,
      votes: 0,
      frames: 0,
      reason: 'unknown',
      proposalSeenAt: null,
    })
  })

  it('sin passageId o sin objeto no es una propuesta', () => {
    expect(parseFaceReviewProposal(null)).toBeNull()
    expect(parseFaceReviewProposal('x')).toBeNull()
    expect(parseFaceReviewProposal({ matched: null })).toBeNull()
    expect(parseFaceReviewProposal(makeFaceReviewProposalWire({ passageId: '' }))).toBeNull()
  })
})

describe('parseFaceReviewPeople', () => {
  it('lee personas con unidad y familia, y tolera nulos', () => {
    const people = parseFaceReviewPeople({
      items: [makeFaceReviewPersonWire(), makeFaceReviewPersonWire({ userId: 'u2', name: 'Beto', unit: null, family: null }), makeFaceReviewPersonWire({ userId: 'u3', unit: undefined })],
    })
    expect(people?.items).toEqual([
      { userId: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' } },
      { userId: 'u2', name: 'Beto', unit: null, family: null },
      { userId: 'u3', name: 'Ana Pérez', unit: null, family: { id: 'fam-1', name: 'Familia Pérez' } },
    ])
  })

  it('descarta filas sin userId y una respuesta que no es un objeto no es un resultado', () => {
    expect(parseFaceReviewPeople({ items: [{ name: 'sin id' }, makeFaceReviewPersonWire()] })?.items).toHaveLength(1)
    expect(parseFaceReviewPeople({})).toEqual({ items: [] })
    expect(parseFaceReviewPeople({ items: 'x' })).toEqual({ items: [] })
    expect(parseFaceReviewPeople(null)).toBeNull()
    expect(parseFaceReviewPeople([])).toBeNull()
  })

  it('las constantes del buscador son las del contrato', () => {
    expect([FACE_REVIEW_PEOPLE_MIN_SEARCH, FACE_REVIEW_PEOPLE_MAX_SEARCH, FACE_REVIEW_PEOPLE_DEFAULT_LIMIT, FACE_REVIEW_PEOPLE_MAX_LIMIT]).toEqual([2, 80, 10, 20])
  })
})

describe('recortes del paso (faceShots)', () => {
  it('un paso sin faceShots (backend anterior) se lee con una lista vacía', () => {
    const wire = makeFaceReviewItemWire()
    delete wire.faceShots
    expect(parseFaceReviewItem(wire)?.faceShots).toEqual([])
  })

  it('conserva el orden en que vienen y los metadatos de cada recorte', () => {
    const item = parseFaceReviewItem(
      makeFaceReviewItemWire({ faceShots: [makeFaceShotWire({ position: 2, quality: 0.9, dt: 0.3 }), makeFaceShotWire({ position: 0, quality: 0.4, detScore: null, norm: null, dt: null })] }),
    )
    expect(item?.faceShots).toEqual([
      { position: 2, quality: 0.9, detScore: 0.91, norm: 23.4, dt: 0.3 },
      { position: 0, quality: 0.4, detScore: null, norm: null, dt: null },
    ])
  })

  it('descarta un recorte ilegible o fuera de 0..4 sin perder el paso', () => {
    const item = parseFaceReviewItem(
      makeFaceReviewItemWire({ faceShots: [makeFaceShotWire({ position: 7 }), { position: 1 }, 'x', makeFaceShotWire({ position: 1, quality: 0.5 })] }),
    )
    expect(item?.faceShots.map((shot) => shot.position)).toEqual([1])
  })

  it('un faceShots que no es lista se lee como vacío', () => {
    expect(parseFaceReviewItem(makeFaceReviewItemWire({ faceShots: 'nope' }))?.faceShots).toEqual([])
  })
})

describe('propuesta: aggregation y crops', () => {
  it('lee la combinación y el resultado por recorte', () => {
    const proposal = parseFaceReviewProposal(
      makeFaceReviewProposalWire({ aggregation: 'topk', crops: [makeFaceCropWire(), makeFaceCropWire({ position: 1, top1User: null, top1: 0.3, top2: null })] }),
    )
    expect(proposal?.aggregation).toBe('topk')
    expect(proposal?.crops).toEqual([
      { position: 0, top1User: { id: 'u1', name: 'Ana Pérez' }, top1: 0.62, top2: 0.41 },
      { position: 1, top1User: null, top1: 0.3, top2: null },
    ])
  })

  it('ausentes o desconocidos quedan en null', () => {
    const wire = makeFaceReviewProposalWire({ aggregation: 'magia', crops: 'x' })
    expect(parseFaceReviewProposal(wire)).toMatchObject({ aggregation: null, crops: null })
    const old = makeFaceReviewProposalWire()
    delete old.aggregation
    delete old.crops
    expect(parseFaceReviewProposal(old)).toMatchObject({ aggregation: null, crops: null })
  })

  it('un crop ilegible se descarta y un puntaje no numérico queda en null', () => {
    const proposal = parseFaceReviewProposal(makeFaceReviewProposalWire({ crops: [{ position: 9 }, makeFaceCropWire({ position: 2, top1: 'alto' })] }))
    expect(proposal?.crops).toEqual([{ position: 2, top1User: { id: 'u1', name: 'Ana Pérez' }, top1: null, top2: 0.41 }])
  })
})
