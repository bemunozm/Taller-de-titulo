import { EMBEDDING_BYTES, EMBEDDING_DIMENSIONS } from './biometrics.constants';

/**
 * Similitud coseno entre dos vectores de rostro (512 float32 little-endian,
 * 2048 bytes). Los vectores del manager vienen L2-normalizados (norma ~1), pero
 * se divide por las normas por si alguno se desvía dentro de la tolerancia.
 * Devuelve un valor en [-1, 1]; `NaN` no se devuelve nunca (norma 0 -> 0).
 *
 * Los vectores solo viven en esta función y en la capa de repositorio: jamás se
 * registran ni se devuelven al cliente.
 */
export function cosineSimilarity(a: Buffer, b: Buffer): number {
  if (a.length !== EMBEDDING_BYTES || b.length !== EMBEDDING_BYTES) {
    throw new RangeError(`Un vector de rostro mide ${EMBEDDING_BYTES} bytes`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    const x = a.readFloatLE(i * 4);
    const y = b.readFloatLE(i * 4);
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dot / denominator;
}
