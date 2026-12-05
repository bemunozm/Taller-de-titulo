/**
 * Defensa contra errores de numeración/tipo de parámetros en SQL crudo (los
 * dobles en memoria y las comparaciones de strings no los ven; Postgres sí:
 * p. ej. `unnest(4::uuid[])` sin el `$` falla con "cannot cast type integer to
 * uuid[]"). Para una sentencia con SUS parámetros reales verifica que:
 *  - los `$n` distintos son exactamente 1..params.length;
 *  - cada `$n` con cast tiene un valor del tipo correcto;
 *  - no queda un literal numérico con cast (`4::uuid[]`, síntoma de un `$` perdido).
 */
export function assertSqlParams(
  rawSql: string,
  params: readonly unknown[],
  label: string,
): void {
  const sql = rawSql
    .replace(/--[^\n]*/g, ' ') // comentarios (pueden nombrar `$4`)
    .replace(/'(?:[^']|'')*'/g, "''"); // literales de texto
  const numbers = new Set<number>();
  const castChecks: Array<{ n: number; type: string }> = [];
  for (const match of sql.matchAll(/\$(\d+)(?:::([a-z_]+(?:\[\])?))?/gi)) {
    const n = Number(match[1]);
    numbers.add(n);
    if (match[2]) castChecks.push({ n, type: match[2].toLowerCase() });
  }
  const expected = Array.from({ length: params.length }, (_, i) => i + 1);
  const found = [...numbers].sort((a, b) => a - b);
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    throw new Error(
      `${label}: los $n usados (${found.join(',')}) no coinciden con los ${params.length} parámetros`,
    );
  }
  const leftover = /[\s(,]\d+::[a-z_]+/i.exec(sql);
  if (leftover) {
    throw new Error(
      `${label}: literal numérico con cast ("${leftover[0].trim()}"): ¿se perdió un "$"?`,
    );
  }
  const isText = (v: unknown): boolean => v === null || typeof v === 'string';
  for (const { n, type } of castChecks) {
    const value = params[n - 1];
    let ok: boolean;
    switch (type) {
      case 'uuid[]':
      case 'text[]':
        ok = Array.isArray(value) && value.every(isText);
        break;
      case 'int':
      case 'integer':
      case 'bigint':
        ok = typeof value === 'number' && Number.isInteger(value);
        break;
      case 'uuid':
      case 'text':
        ok = isText(value);
        break;
      case 'timestamptz':
      case 'timestamp':
        ok =
          value instanceof Date ||
          (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
        break;
      default:
        ok = true;
    }
    if (!ok) {
      throw new Error(
        `${label}: $${n}::${type} recibió un valor de tipo ${Array.isArray(value) ? 'array' : typeof value}`,
      );
    }
  }
}
