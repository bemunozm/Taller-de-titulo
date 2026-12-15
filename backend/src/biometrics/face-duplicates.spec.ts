import { unitEmbedding } from '../test-utils/face-fixtures';
import { findDuplicatePairs } from './face-duplicates';
import {
  MAX_DUPLICATE_PAIRS,
  MAX_DUPLICATE_PEOPLE,
} from './face-identification.constants';
import type { FrontVectorRow } from './face-review.repository';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const vec = (n: number, seed: number, model = 'm1'): FrontVectorRow => ({
  userId: id(n),
  name: `Persona ${n}`,
  model,
  embedding: unitEmbedding(seed),
  unit: n === 1 ? { id: 'unit-1', identifier: 'Casa 12' } : null,
  family: n === 1 ? { id: 'fam-1', name: 'Pérez' } : null,
});

describe('findDuplicatePairs', () => {
  it('lista el par de cuentas con el mismo rostro y no a los distintos', async () => {
    const result = await findDuplicatePairs(
      [vec(2, 1), vec(1, 1), vec(3, 50)],
      0.55,
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      a: {
        id: id(1),
        name: 'Persona 1',
        unit: { id: 'unit-1', identifier: 'Casa 12' },
        family: { id: 'fam-1', name: 'Pérez' },
      },
      b: { id: id(2), name: 'Persona 2', unit: null, family: null },
    });
    expect(result.items[0].similarity).toBeCloseTo(1, 5);
    expect(result.peopleCompared).toBe(3);
    expect(result.peopleTruncated).toBe(false);
    expect(result.pairsTruncated).toBe(false);
  });

  it('no compara vectores de modelos distintos ni una cuenta consigo misma', async () => {
    const result = await findDuplicatePairs(
      [vec(1, 1, 'm1'), vec(2, 1, 'm2'), vec(1, 1, 'm1')],
      0.5,
    );

    expect(result.items).toEqual([]);
  });

  it('un umbral más alto descarta los pares menos parecidos', async () => {
    const low = await findDuplicatePairs([vec(1, 1), vec(2, 2)], -1);
    const high = await findDuplicatePairs([vec(1, 1), vec(2, 2)], 0.999);

    expect(low.items).toHaveLength(1);
    expect(high.items).toHaveLength(0);
  });

  it('acota personas por modelo y pares, y lo dice', async () => {
    const many = Array.from({ length: MAX_DUPLICATE_PEOPLE + 5 }, (_, i) =>
      vec(i + 1, 1),
    );
    const result = await findDuplicatePairs(many, 0.9);

    expect(result.peopleTruncated).toBe(true);
    expect(result.peopleCompared).toBe(MAX_DUPLICATE_PEOPLE);
    expect(result.pairsTruncated).toBe(true);
    expect(result.items).toHaveLength(MAX_DUPLICATE_PAIRS);
  });

  it('cede el event loop mientras calcula (no bloquea de corrido)', async () => {
    const many = Array.from({ length: MAX_DUPLICATE_PEOPLE }, (_, i) =>
      vec(i + 1, i + 1),
    );
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 0);
    await findDuplicatePairs(many, 0.99);
    clearInterval(timer);

    expect(ticks).toBeGreaterThan(0);
  });

  it('un vector normalizado y uno escalado dan la misma similitud (norma 1 precalculada)', async () => {
    const scaled = vec(2, 1);
    const view = new Float32Array(
      scaled.embedding.buffer,
      scaled.embedding.byteOffset,
      512,
    );
    for (let i = 0; i < view.length; i++) view[i] *= 3;

    const result = await findDuplicatePairs([vec(1, 1), scaled], 0.9);

    expect(result.items[0].similarity).toBeCloseTo(1, 5);
  });
});
