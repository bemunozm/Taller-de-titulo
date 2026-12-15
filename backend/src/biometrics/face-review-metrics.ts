import { METRICS_THRESHOLD_SWEEP } from './face-identification.constants';

/**
 * Una identificación REVISADA, tal como llega de la base (solo lo necesario
 * para las métricas; sin nombres ni imágenes).
 */
export interface ReviewedIdentification {
  reviewOutcome: 'confirmed' | 'unknown' | 'unusable';
  /** Persona que el worker identificó (aceptada con su umbral) o NULL. */
  matchedUserId: string | null;
  /** Persona que era según el revisor (solo con `confirmed`); NULL si se anuló. */
  confirmedUserId: string | null;
  score: number | null;
  margin: number | null;
  /** Margen mínimo con el que el worker decidió ESE paso. */
  minMargin: number;
  reason: string;
}

/** Fila del barrido: solo pasos IDENTIFICADOS por el worker. */
export interface ThresholdSweepRow {
  threshold: number;
  /** Identificados que seguirían aceptados con este umbral (score >= t y margen como estaba). */
  stillAccepted: number;
  stillAcceptedCorrect: number;
  stillAcceptedIncorrect: number;
  /** Identificados que este umbral dejaría de aceptar. */
  noLongerAccepted: number;
  /** De ellos, los que eran correctos (aciertos que se perderían). */
  noLongerAcceptedWereCorrect: number;
}

/** Un tramo de score: `[from, to)`; `from` null = sin cota inferior, `to` null = sin cota superior. */
export interface ScoreBucket {
  from: number | null;
  to: number | null;
  count: number;
}

export interface ScoreDistribution {
  /** Pasos no identificados de este grupo. */
  total: number;
  /** Sin score (sin cuadros, galería vacía, sin mayoría). */
  withoutScore: number;
  buckets: ScoreBucket[];
}

export interface ReviewMetrics {
  /** Pasos revisados considerados (todos menos los inutilizables y los excluidos). */
  evaluated: number;
  correctIdentifications: number;
  incorrectIdentifications: number;
  falseIdentifications: number;
  missed: number;
  correctlyUnidentified: number;
  unusable: number;
  excludedErased: number;
  /** Solo pasos identificados por el worker (y revisados). */
  thresholdSweep: ThresholdSweepRow[];
  /**
   * Pasos NO identificados, por la verdad confirmada: `registered` = era una
   * persona registrada (`confirmed`), `unknown` = era un desconocido. Solo la
   * distribución del parecido (`score`); no dice a quién se parecía.
   */
  unidentifiedScores: {
    registered: ScoreDistribution;
    unknown: ScoreDistribution;
  };
}

function emptyDistribution(): ScoreDistribution {
  const edges = METRICS_THRESHOLD_SWEEP;
  const buckets: ScoreBucket[] = [{ from: null, to: edges[0], count: 0 }];
  edges.forEach((edge, index) => {
    buckets.push({ from: edge, to: edges[index + 1] ?? null, count: 0 });
  });
  return { total: 0, withoutScore: 0, buckets };
}

function addScore(distribution: ScoreDistribution, score: number | null) {
  distribution.total += 1;
  if (score === null) {
    distribution.withoutScore += 1;
    return;
  }
  const bucket = distribution.buckets.find(
    (b) =>
      (b.from === null || score >= b.from) && (b.to === null || score < b.to),
  );
  if (bucket) {
    bucket.count += 1;
  }
}

/**
 * Métricas sobre los pasos REVISADOS. Definición exacta (la verdad es la
 * decisión del revisor; `M` = la persona que el worker aceptó con su umbral,
 * `C` = la persona confirmada):
 *
 *  - `unusable`: el revisor marcó "inutilizable". No entra en nada más.
 *  - `excludedErased`: revisados que ya no se pueden evaluar porque se borró la
 *    CUENTA de una persona involucrada (la FK la dejó en NULL: `confirmed` sin
 *    `C`, o `reason = identified` sin `M`). Revocar el registro del rostro NO
 *    produce este caso: borra la fila entera. No entran en nada más.
 *  - Con `confirmed` (era una persona REGISTRADA, `C`: el backend solo deja
 *    confirmar a quien tiene su rostro registrado al revisar):
 *      · `correctIdentifications`: `M = C`.
 *      · `incorrectIdentifications`: `M` es OTRA persona (propuso a otro).
 *      · `missed` (omitidas): `M` es NULL; el sistema no identificó a una
 *        persona que sí estaba registrada.
 *  - Con `unknown` ("no es nadie registrado", incluye residentes sin
 *    registro):
 *      · `falseIdentifications`: `M` no es NULL; propuso a alguien.
 *      · `correctlyUnidentified`: `M` es NULL.
 *
 * Barrido de umbral (solo pasos identificados y evaluados, `M` no NULL): para
 * cada `t`, el paso seguiría aceptado si `score >= t` y (`margin` NULL o
 * `margin >= minMargin` del paso: el margen se deja como estaba). Se cuenta
 * cuántos seguirían aceptados y de ellos cuántos eran correctos (`confirmed` y
 * `M = C`), y cuántos dejarían de aceptarse y de ellos cuántos eran aciertos.
 * LÍMITE: SOLO se puede SUBIR el umbral. De un paso no identificado no se
 * guarda a qué residente se parecía (minimización de datos), así que no se
 * puede decir si un umbral más bajo habría acertado: de esos pasos solo se
 * informa la distribución de `score` según la verdad (`unidentifiedScores`).
 */
export function computeReviewMetrics(
  rows: readonly ReviewedIdentification[],
): ReviewMetrics {
  const metrics: ReviewMetrics = {
    evaluated: 0,
    correctIdentifications: 0,
    incorrectIdentifications: 0,
    falseIdentifications: 0,
    missed: 0,
    correctlyUnidentified: 0,
    unusable: 0,
    excludedErased: 0,
    thresholdSweep: METRICS_THRESHOLD_SWEEP.map((threshold) => ({
      threshold,
      stillAccepted: 0,
      stillAcceptedCorrect: 0,
      stillAcceptedIncorrect: 0,
      noLongerAccepted: 0,
      noLongerAcceptedWereCorrect: 0,
    })),
    unidentifiedScores: {
      registered: emptyDistribution(),
      unknown: emptyDistribution(),
    },
  };

  for (const row of rows) {
    if (row.reviewOutcome === 'unusable') {
      metrics.unusable += 1;
      continue;
    }
    const confirmedErased =
      row.reviewOutcome === 'confirmed' && row.confirmedUserId === null;
    const matchedErased =
      row.reason === 'identified' && row.matchedUserId === null;
    if (confirmedErased || matchedErased) {
      metrics.excludedErased += 1;
      continue;
    }
    metrics.evaluated += 1;

    if (row.reviewOutcome === 'confirmed') {
      if (row.matchedUserId === row.confirmedUserId) {
        metrics.correctIdentifications += 1;
      } else if (row.matchedUserId !== null) {
        metrics.incorrectIdentifications += 1;
      } else {
        metrics.missed += 1;
      }
    } else if (row.matchedUserId !== null) {
      metrics.falseIdentifications += 1;
    } else {
      metrics.correctlyUnidentified += 1;
    }

    if (row.matchedUserId === null) {
      addScore(
        row.reviewOutcome === 'confirmed'
          ? metrics.unidentifiedScores.registered
          : metrics.unidentifiedScores.unknown,
        row.score,
      );
      continue;
    }
    const correct =
      row.reviewOutcome === 'confirmed' &&
      row.matchedUserId === row.confirmedUserId;
    for (const sweep of metrics.thresholdSweep) {
      const stays =
        row.score !== null &&
        row.score >= sweep.threshold &&
        (row.margin === null || row.margin >= row.minMargin);
      if (stays) {
        sweep.stillAccepted += 1;
        if (correct) sweep.stillAcceptedCorrect += 1;
        else sweep.stillAcceptedIncorrect += 1;
      } else {
        sweep.noLongerAccepted += 1;
        if (correct) sweep.noLongerAcceptedWereCorrect += 1;
      }
    }
  }
  return metrics;
}
