/** Largo máximo del texto de una búsqueda libre (se trunca, no se rechaza). */
export const MAX_SEARCH_LENGTH = 100;

/**
 * Texto de búsqueda listo para un `LIKE`/`ILIKE` de "contiene": recortado,
 * acotado a `maxLength` y con los comodines (`%`, `_`) y el escape (`\`)
 * escapados con `\` (el escape por defecto de Postgres), de modo que el
 * usuario busque texto literal y no pueda armar patrones costosos. Sin regex
 * sobre el texto crudo: el recorrido es lineal y el largo está acotado antes.
 * `null` si no queda nada que buscar.
 */
export function containsPattern(
  input: string | undefined,
  maxLength: number = MAX_SEARCH_LENGTH,
): string | null {
  if (typeof input !== 'string') {
    return null;
  }
  const trimmed = input.slice(0, maxLength).trim();
  if (trimmed.length === 0) {
    return null;
  }
  let escaped = '';
  for (const char of trimmed) {
    escaped +=
      char === '%' || char === '_' || char === '\\' ? `\\${char}` : char;
  }
  return `%${escaped}%`;
}
