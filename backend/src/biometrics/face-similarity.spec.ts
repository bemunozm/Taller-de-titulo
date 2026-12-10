import { EMBEDDING_BYTES, EMBEDDING_DIMENSIONS } from './biometrics.constants';
import { cosineSimilarity } from './face-similarity';

function vector(values: (index: number) => number): Buffer {
  const out = Buffer.alloc(EMBEDDING_BYTES);
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    out.writeFloatLE(values(i), i * 4);
  }
  return out;
}

describe('cosineSimilarity', () => {
  const a = vector((i) => (i % 2 === 0 ? 1 : -1));
  const b = vector((i) => (i % 2 === 0 ? -1 : 1));
  const orthogonal = vector((i) => (i < 256 ? 1 : 0));
  const other = vector((i) => (i < 256 ? 0 : 1));

  it('un vector contra sí mismo es 1; el opuesto es -1; ortogonales 0', () => {
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 6);
    expect(cosineSimilarity(a, b)).toBeCloseTo(-1, 6);
    expect(cosineSimilarity(orthogonal, other)).toBeCloseTo(0, 6);
  });

  it('no depende de la escala (divide por las normas)', () => {
    const scaled = vector((i) => (i % 2 === 0 ? 3 : -3));
    expect(cosineSimilarity(a, scaled)).toBeCloseTo(1, 6);
  });

  it('un vector nulo da 0 (nunca NaN)', () => {
    expect(
      cosineSimilarity(
        vector(() => 0),
        a,
      ),
    ).toBe(0);
  });

  it('exige vectores de 2048 bytes', () => {
    expect(() => cosineSimilarity(Buffer.alloc(10), a)).toThrow(RangeError);
  });
});
