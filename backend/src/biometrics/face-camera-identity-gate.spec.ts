import { EMBEDDING_BYTES } from './biometrics.constants';
import { evaluateIdentityGate } from './face-camera-identity-gate';

function vec(...weights: number[]): Buffer {
  const bytes = Buffer.alloc(EMBEDDING_BYTES);
  const norm = Math.sqrt(weights.reduce((sum, w) => sum + w * w, 0));
  weights.forEach((w, i) => bytes.writeFloatLE(w / norm, i * 4));
  return bytes;
}

const MODEL = 'm';
const base = {
  model: MODEL,
  selfies: [vec(1)],
  others: new Map<string, Buffer[]>([['otra', [vec(0, 1)]]]),
  minSimilarity: 0.3,
  minAccepted: 2,
};
const cand = (embedding: Buffer, model = MODEL) => ({ embedding, model });

describe('evaluateIdentityGate', () => {
  it('acepta recortes parecidos a la persona y a nadie más; pasa con al menos 2', () => {
    const result = evaluateIdentityGate({
      ...base,
      candidates: [cand(vec(0.9, 0.1)), cand(vec(0.8, 0, 0.2))],
    });

    expect(result).toMatchObject({
      accepted: [true, true],
      acceptedCount: 2,
      discardedCount: 0,
      passed: true,
    });
  });

  it('descarta por similitud mínima (>= es suficiente, < no)', () => {
    const exact = evaluateIdentityGate({
      ...base,
      minSimilarity: 1,
      candidates: [cand(vec(1)), cand(vec(1))],
    });
    expect(exact.passed).toBe(true);

    const low = evaluateIdentityGate({
      ...base,
      candidates: [cand(vec(0.2, 0, 1)), cand(vec(1))],
    });
    expect(low.reasons).toEqual(['below_min_similarity', null]);
    expect(low.passed).toBe(false);
    expect(low.discardedByReason).toEqual({ below_min_similarity: 1 });
  });

  it('descarta el recorte que se parece igual o más a otra persona (empate cuenta como ambiguo)', () => {
    const result = evaluateIdentityGate({
      ...base,
      candidates: [cand(vec(1, 1)), cand(vec(0.4, 0.9)), cand(vec(1, 0.1))],
    });

    expect(result.reasons).toEqual([
      'closer_to_other_person',
      'closer_to_other_person',
      null,
    ]);
    expect(result.passed).toBe(false);
  });

  it('compara contra CADA otra persona y también contra todas sus vectores', () => {
    const others = new Map<string, Buffer[]>([
      ['a', [vec(0, 1), vec(0, 0, 1)]],
      ['b', [vec(0.9, 0, 0, 1)]],
    ]);
    const result = evaluateIdentityGate({
      ...base,
      others,
      candidates: [cand(vec(0.9, 0, 0, 1.0))],
      minAccepted: 1,
    });

    expect(result.reasons).toEqual(['closer_to_other_person']);
  });

  it('un modelo distinto se descarta sin comparar', () => {
    const result = evaluateIdentityGate({
      ...base,
      candidates: [cand(vec(1), 'otro'), cand(vec(1))],
    });

    expect(result.reasons).toEqual(['model_mismatch', null]);
  });

  it('sin selfies nada pasa; sin otras personas solo cuenta la similitud', () => {
    expect(
      evaluateIdentityGate({
        ...base,
        selfies: [],
        candidates: [cand(vec(1)), cand(vec(1))],
      }).passed,
    ).toBe(false);
    expect(
      evaluateIdentityGate({
        ...base,
        others: new Map(),
        candidates: [cand(vec(1)), cand(vec(1))],
      }).passed,
    ).toBe(true);
  });
});
