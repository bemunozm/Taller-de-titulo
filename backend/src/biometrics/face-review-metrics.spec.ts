import {
  computeReviewMetrics,
  type ReviewedIdentification,
} from './face-review-metrics';

const ANA = 'a0000000-0000-4000-8000-000000000001';
const BETO = 'b0000000-0000-4000-8000-000000000002';

function row(
  overrides: Partial<ReviewedIdentification>,
): ReviewedIdentification {
  return {
    reviewOutcome: 'confirmed',
    matchedUserId: null,
    confirmedUserId: null,
    score: null,
    margin: null,
    minMargin: 0.05,
    reason: 'low_score',
    ...overrides,
  };
}

describe('computeReviewMetrics (casos construidos a mano)', () => {
  const rows: ReviewedIdentification[] = [
    // 1) correcta: identificó a Ana y era Ana (score 0.62)
    row({
      matchedUserId: ANA,
      confirmedUserId: ANA,
      score: 0.62,
      margin: 0.2,
      reason: 'identified',
    }),
    // 2) correcta con score justo 0.30
    row({
      matchedUserId: ANA,
      confirmedUserId: ANA,
      score: 0.3,
      margin: 0.1,
      reason: 'identified',
    }),
    // 3) incorrecta: propuso a Beto y era Ana
    row({
      matchedUserId: BETO,
      confirmedUserId: ANA,
      score: 0.45,
      margin: 0.12,
      reason: 'identified',
    }),
    // 4) falsa: propuso a Ana y era un desconocido
    row({
      reviewOutcome: 'unknown',
      matchedUserId: ANA,
      score: 0.5,
      margin: 0.2,
      reason: 'identified',
    }),
    // 5) omitida: era Ana registrada y no se identificó (score 0.28)
    row({ confirmedUserId: ANA, score: 0.28, reason: 'low_score' }),
    // 6) omitida sin score (sin cuadros)
    row({ confirmedUserId: BETO, score: null, reason: 'no_frames' }),
    // 7) desconocido bien dejado (score 0.12)
    row({ reviewOutcome: 'unknown', score: 0.12, reason: 'low_score' }),
    // 8) desconocido bien dejado con score 0.61
    row({ reviewOutcome: 'unknown', score: 0.61, reason: 'low_margin' }),
    // 9) inutilizable: no entra en nada
    row({
      reviewOutcome: 'unusable',
      matchedUserId: ANA,
      score: 0.9,
      reason: 'identified',
    }),
    // 10) excluida: confirmada pero la persona se borró
    row({
      confirmedUserId: null,
      matchedUserId: ANA,
      score: 0.9,
      reason: 'identified',
    }),
    // 11) excluida: identificada pero la persona se borró
    row({
      matchedUserId: null,
      confirmedUserId: ANA,
      score: 0.7,
      reason: 'identified',
    }),
  ];
  const metrics = computeReviewMetrics(rows);

  it('cuenta cada categoría con su definición exacta', () => {
    expect(metrics).toMatchObject({
      evaluated: 8,
      correctIdentifications: 2,
      incorrectIdentifications: 1,
      falseIdentifications: 1,
      missed: 2,
      correctlyUnidentified: 2,
      unusable: 1,
      excludedErased: 2,
    });
  });

  it('las categorías de los evaluados suman evaluated; unusable y excluidos quedan aparte', () => {
    const sum =
      metrics.correctIdentifications +
      metrics.incorrectIdentifications +
      metrics.falseIdentifications +
      metrics.missed +
      metrics.correctlyUnidentified;
    expect(sum).toBe(metrics.evaluated);
  });

  it('el barrido de umbral solo cubre los pasos IDENTIFICADOS (los casos 1 a 4) y solo puede SUBIR el umbral', () => {
    const at = (threshold: number) =>
      metrics.thresholdSweep.find((s) => s.threshold === threshold);
    // Identificados evaluados: scores 0.62 (ok), 0.30 (ok), 0.45 (otro), 0.50 (falsa).
    expect(at(0.15)).toMatchObject({
      stillAccepted: 4,
      stillAcceptedCorrect: 2,
      stillAcceptedIncorrect: 2,
      noLongerAccepted: 0,
      noLongerAcceptedWereCorrect: 0,
    });
    expect(at(0.3)).toMatchObject({ stillAccepted: 4, noLongerAccepted: 0 });
    // 0.35 deja fuera al 0.30 (que era correcto).
    expect(at(0.35)).toMatchObject({
      stillAccepted: 3,
      stillAcceptedCorrect: 1,
      stillAcceptedIncorrect: 2,
      noLongerAccepted: 1,
      noLongerAcceptedWereCorrect: 1,
    });
    // 0.50 deja el 0.62 y el 0.50 (falsa).
    expect(at(0.5)).toMatchObject({
      stillAccepted: 2,
      stillAcceptedCorrect: 1,
      stillAcceptedIncorrect: 1,
      noLongerAccepted: 2,
      noLongerAcceptedWereCorrect: 1,
    });
    // 0.60 solo el 0.62.
    expect(at(0.6)).toMatchObject({
      stillAccepted: 1,
      stillAcceptedCorrect: 1,
      stillAcceptedIncorrect: 0,
    });
  });

  it('el barrido NO afirma nada de los no identificados: solo la distribución de score según la verdad', () => {
    const { registered, unknown } = metrics.unidentifiedScores;
    expect(registered.total).toBe(2);
    expect(registered.withoutScore).toBe(1);
    expect(unknown.total).toBe(2);
    expect(unknown.withoutScore).toBe(0);
    const bucketCount = (d: typeof registered, from: number | null) =>
      d.buckets.find((b) => b.from === from)?.count;
    // 0.28 cae en [0.25, 0.30)
    expect(bucketCount(registered, 0.25)).toBe(1);
    // 0.12 en el tramo "< 0.15" y 0.61 en ">= 0.60"
    expect(bucketCount(unknown, null)).toBe(1);
    expect(bucketCount(unknown, 0.6)).toBe(1);
    expect(JSON.stringify(metrics.thresholdSweep)).not.toContain('Candidate');
  });

  it('el margen del paso se respeta en el barrido (margen bajo: ya no estaba aceptado)', () => {
    const result = computeReviewMetrics([
      row({
        matchedUserId: ANA,
        confirmedUserId: ANA,
        score: 0.9,
        margin: 0.01,
        minMargin: 0.05,
        reason: 'identified',
      }),
    ]);
    expect(result.thresholdSweep[0]).toMatchObject({
      stillAccepted: 0,
      noLongerAccepted: 1,
      noLongerAcceptedWereCorrect: 1,
    });
  });

  it('sin filas: todo en cero', () => {
    const empty = computeReviewMetrics([]);
    expect(empty.evaluated).toBe(0);
    expect(empty.thresholdSweep).toHaveLength(10);
    expect(empty.thresholdSweep.map((s) => s.threshold)).toEqual([
      0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6,
    ]);
  });
});
