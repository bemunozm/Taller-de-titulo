import { cosineSimilarity } from './face-similarity';

/** Motivos FIJOS de descarte (nunca llevan datos de la persona ni del vector). */
export type IdentityGateReason =
  | 'below_min_similarity'
  | 'closer_to_other_person'
  | 'model_mismatch';

export interface IdentityGateInput {
  /** Vectores de los recortes candidatos, en el mismo orden que sus modelos. */
  candidates: ReadonlyArray<{ embedding: Buffer; model: string }>;
  /** Modelo de las selfies y de la galería con que se compara. */
  model: string;
  /** Selfies (vectores) de la persona confirmada. */
  selfies: readonly Buffer[];
  /** Vectores de CADA OTRA persona de la galería del condominio. */
  others: ReadonlyMap<string, readonly Buffer[]>;
  /** Similitud coseno mínima con las selfies de la persona confirmada. */
  minSimilarity: number;
  /** Recortes que deben cumplir para aprender algo. */
  minAccepted: number;
}

export interface IdentityGateResult {
  /** Un booleano por candidato: pasó la compuerta. */
  accepted: boolean[];
  /** Motivo de descarte por candidato (`null` si pasó). */
  reasons: Array<IdentityGateReason | null>;
  acceptedCount: number;
  discardedCount: number;
  /** `true` solo si al menos `minAccepted` recortes cumplieron. */
  passed: boolean;
  /** Descartes por motivo (conteos para la auditoría). */
  discardedByReason: Partial<Record<IdentityGateReason, number>>;
}

function maxSimilarity(embedding: Buffer, vectors: readonly Buffer[]): number {
  let best = -Infinity;
  for (const vector of vectors) {
    const value = cosineSimilarity(embedding, vector);
    if (value > best) best = value;
  }
  return best;
}

/**
 * Compuerta de identidad antes de aprender de una confirmación humana: un
 * recorte solo se acepta si (a) su similitud máxima con las selfies de la
 * persona confirmada es >= `minSimilarity`, y (b) NO es más parecido a ninguna
 * otra persona de la galería del condominio (el máximo contra cada otra
 * persona es estrictamente menor que el de la persona confirmada). Si menos de
 * `minAccepted` recortes cumplen, el paso entero no aporta nada (`passed =
 * false`): un error del revisor o un recorte ambiguo no debe envenenar la
 * galería. Función pura: sin E/S ni registro de vectores.
 */
export function evaluateIdentityGate(
  input: IdentityGateInput,
): IdentityGateResult {
  const accepted: boolean[] = [];
  const reasons: Array<IdentityGateReason | null> = [];
  const discardedByReason: Partial<Record<IdentityGateReason, number>> = {};
  for (const candidate of input.candidates) {
    let reason: IdentityGateReason | null = null;
    if (candidate.model !== input.model) {
      reason = 'model_mismatch';
    } else {
      const own = maxSimilarity(candidate.embedding, input.selfies);
      if (!(own >= input.minSimilarity)) {
        reason = 'below_min_similarity';
      } else {
        for (const vectors of input.others.values()) {
          if (
            vectors.length > 0 &&
            maxSimilarity(candidate.embedding, vectors) >= own
          ) {
            reason = 'closer_to_other_person';
            break;
          }
        }
      }
    }
    accepted.push(reason === null);
    reasons.push(reason);
    if (reason !== null) {
      discardedByReason[reason] = (discardedByReason[reason] ?? 0) + 1;
    }
  }
  const acceptedCount = accepted.filter(Boolean).length;
  return {
    accepted,
    reasons,
    acceptedCount,
    discardedCount: accepted.length - acceptedCount,
    passed: acceptedCount >= input.minAccepted,
    discardedByReason,
  };
}
