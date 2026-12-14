/**
 * Quita del Markdown las notas internas para el equipo legal ("> **Nota para revisión legal …**"): no son parte
 * del texto publicado y nunca deben llegar al navegador. ÚNICA implementación: la usan el parser (también en tests)
 * y el plugin de Vite que las elimina del bundle (`build/legalDocuments.ts`), por eso es pura y sin alias `@/`.
 *
 * Una nota es un bloque de cita (líneas consecutivas que empiezan con `>`, con sangría opcional: puede ir dentro de
 * un ítem de lista) cuya primera línea con contenido empieza por "Nota para revisión legal", con o sin negrita y
 * con o sin paréntesis ("Nota para revisión legal (punto crítico):"). Se quita el bloque entero, con sus listas.
 */
const QUOTE_LINE = /^\s*>/
const QUOTE_PREFIX = /^\s*(?:>\s?)+/
// Escrito con `\s+` y `[óo]` a propósito: el código del bundle no debe contener el texto literal de una nota,
// porque `scripts/check-dist-legal.mjs` lo busca en `dist` y fallaría contra el propio filtro.
const NOTE_START = /^(?:\*\*|__)?\s*Nota\s+para\s+revisi[óo]n\s+legal/i

export function stripLawyerNotesFromSource(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const kept: string[] = []
  let index = 0

  while (index < lines.length) {
    if (!QUOTE_LINE.test(lines[index])) {
      kept.push(lines[index])
      index += 1
      continue
    }
    let end = index
    while (end < lines.length && QUOTE_LINE.test(lines[end])) {
      end += 1
    }
    const group = lines.slice(index, end)
    const first = group.map((line) => line.replace(QUOTE_PREFIX, '').trim()).find((text) => text !== '')
    if (first !== undefined && NOTE_START.test(first)) {
      // Se descarta también la línea en blanco que seguía a la nota, para no dejar dos seguidas.
      index = end < lines.length && lines[end].trim() === '' ? end + 1 : end
    } else {
      kept.push(...group)
      index = end
    }
  }
  return kept.join('\n')
}
