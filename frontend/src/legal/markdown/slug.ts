/** "¿Qué datos tratamos?" → "que-datos-tratamos" (sin acentos, minúsculas, guiones). */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' y ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Entrega slugs que no se repiten dentro de un documento, comparando contra el conjunto FINAL de ids: el segundo
 * "Texto del cartel" pasa a "texto-del-cartel-2", y si un título ya era "Texto del cartel 2" el repetido salta a "-3"
 * en vez de chocar. El orden de llamada es el del documento, así que los ids son estables mientras el texto no cambie.
 */
export function createSlugger(): (text: string) => string {
  const used = new Set<string>()
  const next = new Map<string, number>()
  return (text: string): string => {
    const base = slugify(text) || 'seccion'
    let candidate = base
    let counter = next.get(base) ?? 1
    while (used.has(candidate)) {
      counter += 1
      candidate = `${base}-${counter}`
    }
    next.set(base, counter)
    used.add(candidate)
    return candidate
  }
}
