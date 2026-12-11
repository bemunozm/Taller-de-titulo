import type { FaceReviewItem } from '@/types/faceReview'

/** Elemento de `GET /biometrics/review/passages` tal como llega por la red (JSON), pendiente de revisión e identificado. */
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
      model: 'face-model',
      threshold: 0.4,
      minMargin: 0.05,
      createdAt: '2026-12-10T10:00:01.000Z',
    },
    review: null,
    ...overrides,
  }
}

/** Revisión tal como llega por la red. */
export function makeFaceReviewDecisionWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    outcome: 'confirmed',
    confirmed: { id: 'u1', name: 'Ana Pérez' },
    reviewedBy: { id: 'admin-1', name: 'Admin' },
    reviewedAt: '2026-12-10T12:00:00.000Z',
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
    identification: {
      matched: { id: 'u1', name: 'Ana Pérez' },
      score: 0.62,
      margin: 0.21,
      votes: 5,
      frames: 7,
      reason: 'identified',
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

export function makeFaceReviewMetricsWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const distribution = { total: 3, withoutScore: 1, buckets: [{ from: null, to: 0.15, count: 1 }, { from: 0.15, to: 0.2, count: 1 }, { from: 0.6, to: null, count: 0 }] }
  return {
    from: null,
    to: null,
    totals: { identifications: 12, reviewed: 10, pending: 2 },
    sweepNote: 'El barrido solo puede subir el umbral.',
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
