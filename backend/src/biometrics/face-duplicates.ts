import { EMBEDDING_BYTES, EMBEDDING_DIMENSIONS } from './biometrics.constants';
import {
  DUPLICATE_YIELD_EVERY_ROWS,
  MAX_DUPLICATE_PAIRS,
  MAX_DUPLICATE_PEOPLE,
} from './face-identification.constants';
import type { FrontVectorRow, HouseholdRef } from './face-review.repository';

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Vector de 512 float32 LE como `Float32Array` de norma 1 (norma 0 -> todo ceros). */
function normalizedVector(buffer: Buffer): Float32Array {
  if (buffer.length !== EMBEDDING_BYTES) {
    throw new RangeError(`Un vector de rostro mide ${EMBEDDING_BYTES} bytes`);
  }
  const out = new Float32Array(EMBEDDING_DIMENSIONS);
  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    const value = buffer.readFloatLE(i * 4);
    out[i] = value;
    norm += value * value;
  }
  const scale = norm === 0 ? 0 : 1 / Math.sqrt(norm);
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    out[i] *= scale;
  }
  return out;
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

/** Una cuenta de un par de duplicados, con su casa y hogar en el condominio. */
export interface DuplicatePerson extends HouseholdRef {
  id: string;
  name: string;
}

function personOf(row: FrontVectorRow): DuplicatePerson {
  return { id: row.userId, name: row.name, unit: row.unit, family: row.family };
}

export interface DuplicatePair {
  a: DuplicatePerson;
  b: DuplicatePerson;
  similarity: number;
}

export interface DuplicatesResult {
  items: DuplicatePair[];
  /** Personas realmente comparadas (después del tope por modelo). */
  peopleCompared: number;
  /** Había más personas de un mismo modelo que `MAX_DUPLICATE_PEOPLE`: las demás no se compararon. */
  peopleTruncated: boolean;
  /** Había más pares sobre el umbral que `MAX_DUPLICATE_PAIRS`: solo van los más parecidos. */
  pairsTruncated: boolean;
}

/**
 * Pares de CUENTAS DISTINTAS cuyo rostro frontal se parece más que
 * `minSimilarity` (similitud coseno, `cosineSimilarity`). Solo se comparan
 * vectores del MISMO modelo (los de otro modelo no son comparables). COSTE
 * CUADRÁTICO: n personas = n(n-1)/2 comparaciones de 512 dimensiones; por eso
 * se comparan a lo sumo `MAX_DUPLICATE_PEOPLE` personas por modelo (orden
 * estable por id) y se devuelven a lo sumo `MAX_DUPLICATE_PAIRS` pares, los
 * más parecidos primero. Los vectores solo viven en esta función.
 *
 * Rendimiento: cada vector se convierte UNA vez a `Float32Array` ya
 * normalizado (norma 1), así cada par es un producto punto de 512 términos sin
 * lecturas de `Buffer` ni raíces; y cada `DUPLICATE_YIELD_EVERY_ROWS` filas
 * del bucle externo se cede el event loop (`setImmediate`) para no bloquear el
 * servidor segundos.
 */
export async function findDuplicatePairs(
  vectors: readonly FrontVectorRow[],
  minSimilarity: number,
): Promise<DuplicatesResult> {
  const byModel = new Map<string, FrontVectorRow[]>();
  for (const row of vectors) {
    const group = byModel.get(row.model) ?? [];
    group.push(row);
    byModel.set(row.model, group);
  }

  const pairs: DuplicatePair[] = [];
  let compared = 0;
  let peopleTruncated = false;
  for (const group of byModel.values()) {
    // Una misma cuenta nunca se compara consigo misma.
    const unique = [...new Map(group.map((row) => [row.userId, row])).values()];
    if (unique.length > MAX_DUPLICATE_PEOPLE) {
      peopleTruncated = true;
    }
    const people = unique.slice(0, MAX_DUPLICATE_PEOPLE);
    const units = people.map((row) => normalizedVector(row.embedding));
    compared += people.length;
    for (let i = 0; i < people.length; i++) {
      if (i > 0 && i % DUPLICATE_YIELD_EVERY_ROWS === 0) {
        await yieldToEventLoop();
      }
      for (let j = i + 1; j < people.length; j++) {
        const similarity = dot(units[i], units[j]);
        if (similarity >= minSimilarity) {
          const [first, second] =
            people[i].userId < people[j].userId
              ? [people[i], people[j]]
              : [people[j], people[i]];
          pairs.push({
            a: personOf(first),
            b: personOf(second),
            similarity,
          });
        }
      }
    }
  }
  pairs.sort(
    (x, y) =>
      y.similarity - x.similarity ||
      x.a.id.localeCompare(y.a.id) ||
      x.b.id.localeCompare(y.b.id),
  );
  return {
    items: pairs.slice(0, MAX_DUPLICATE_PAIRS),
    peopleCompared: compared,
    peopleTruncated,
    pairsTruncated: pairs.length > MAX_DUPLICATE_PAIRS,
  };
}
