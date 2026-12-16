import type { FaceReviewConfirmedPerson, FaceReviewItem, FaceReviewPerson } from '@/types/faceReview'

/** Elemento de `GET /biometrics/review/passages` tal como llega por la red (JSON), pendiente de revisión e identificado (propuesta ya vista). */
export function makeFaceReviewItemWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    passageId: 'p1',
    cameraId: 'cam-1',
    cameraName: 'Acceso peatonal',
    direction: 'entry',
    crossedAt: '2026-12-10T10:00:00.000Z',
    hasFace: true,
    hasSnapshot: true,
    identification: {
      matched: { id: 'u1', name: 'Ana Pérez' },
      score: 0.62,
      margin: 0.21,
      votes: 5,
      frames: 7,
      reason: 'identified',
      proposalHidden: false,
      model: 'face-model',
      threshold: 0.4,
      minMargin: 0.05,
      createdAt: '2026-12-10T10:00:01.000Z',
    },
    review: null,
    ...overrides,
  }
}

/** Un recorte de `faceShots[]` tal como llega por la red. */
export function makeFaceShotWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { position: 0, quality: 0.62, detScore: 0.91, norm: 23.4, dt: -0.4, ...overrides }
}

/** Un `crops[]` de la propuesta tal como llega por la red. */
export function makeFaceCropWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { position: 0, top1User: { id: 'u1', name: 'Ana Pérez' }, top1: 0.62, top2: 0.41, ...overrides }
}

/** La `identification` de un paso pendiente con la propuesta oculta (revisión a ciegas), tal como llega por la red. */
export function makeHiddenIdentificationWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    ...overrides,
  }
}

/** Paso pendiente con la propuesta oculta, tal como llega por la red. */
export function makeHiddenFaceReviewItemWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return makeFaceReviewItemWire({ identification: makeHiddenIdentificationWire(), ...overrides })
}

/** Respuesta de `GET .../passages/:passageId/proposal`. */
export function makeFaceReviewProposalWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    ...overrides,
  }
}

/** Una persona de `GET /biometrics/review/people` tal como llega por la red. */
export function makeFaceReviewPersonWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { userId: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' }, ...overrides }
}

/** Persona del buscador ya parseada. */
export function makeFaceReviewPerson(overrides: Partial<FaceReviewPerson> = {}): FaceReviewPerson {
  return { userId: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' }, ...overrides }
}

/** `review.confirmed` tal como llega por la red (con casa y hogar). */
export function makeFaceReviewConfirmedPersonWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' }, ...overrides }
}

/** `review.confirmed` ya parseado. */
export function makeFaceReviewConfirmedPerson(overrides: Partial<FaceReviewConfirmedPerson> = {}): FaceReviewConfirmedPerson {
  return { id: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' }, ...overrides }
}

/** `latestConfig` de las métricas tal como llega por la red. */
export function makeFaceReviewLatestConfigWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { threshold: 0.45, minMargin: 0.06, model: 'face-model', usedAt: '2026-12-12T10:00:00.000Z', ...overrides }
}

/** Revisión tal como llega por la red. */
export function makeFaceReviewDecisionWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    outcome: 'confirmed',
    confirmed: makeFaceReviewConfirmedPersonWire(),
    reviewedBy: { id: 'admin-1', name: 'Admin' },
    reviewedAt: '2026-12-10T12:00:00.000Z',
    proposalSeen: true,
    ...overrides,
  }
}

/** Elemento ya parseado (la forma que consumen los helpers). */
export function makeFaceReviewItem(overrides: Partial<FaceReviewItem> = {}, identification: Partial<FaceReviewItem['identification']> = {}): FaceReviewItem {
  return {
    passageId: 'p1',
    cameraId: 'cam-1',
    cameraName: 'Acceso peatonal',
    direction: 'entry',
    crossedAt: '2026-12-10T10:00:00.000Z',
    hasFace: true,
    hasSnapshot: true,
    faceShots: [],
    identification: {
      matched: { id: 'u1', name: 'Ana Pérez' },
      score: 0.62,
      margin: 0.21,
      votes: 5,
      frames: 7,
      reason: 'identified',
      proposalHidden: false,
      model: 'face-model',
      threshold: 0.4,
      minMargin: 0.05,
      createdAt: '2026-12-10T10:00:01.000Z',
      ...identification,
    },
    review: null,
    ...overrides,
  }
}

/** Identificación ya parseada con la propuesta oculta (todo lo que la revelaría en `null`). */
export const HIDDEN_IDENTIFICATION: Partial<FaceReviewItem['identification']> = {
  matched: null,
  score: null,
  margin: null,
  votes: null,
  frames: null,
  reason: null,
  proposalHidden: true,
}

export function makeFaceReviewMetricsWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const distribution = { total: 3, withoutScore: 1, buckets: [{ from: null, to: 0.15, count: 1 }, { from: 0.15, to: 0.2, count: 1 }, { from: 0.6, to: null, count: 0 }] }
  return {
    from: null,
    to: null,
    blind: false,
    totals: { identifications: 12, reviewed: 10, pending: 2, blindReviewed: 6 },
    sweepNote: 'El barrido solo puede subir el umbral.',
    latestConfig: makeFaceReviewLatestConfigWire(),
    truncated: false,
    results: {
      evaluated: 8,
      correctIdentifications: 4,
      incorrectIdentifications: 1,
      falseIdentifications: 1,
      missed: 1,
      correctlyUnidentified: 1,
      unusable: 1,
      excludedErased: 1,
      unidentifiedScores: { registered: distribution, unknown: { ...distribution, total: 1 } },
    },
    thresholdSweep: [
      { threshold: 0.4, stillAccepted: 6, stillAcceptedCorrect: 4, stillAcceptedIncorrect: 2, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 },
      { threshold: 0.5, stillAccepted: 4, stillAcceptedCorrect: 3, stillAcceptedIncorrect: 1, noLongerAccepted: 2, noLongerAcceptedWereCorrect: 1 },
    ],
    ...overrides,
  }
}
