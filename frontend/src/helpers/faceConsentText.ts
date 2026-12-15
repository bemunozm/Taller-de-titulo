/** Primer bloque = título; el resto, párrafos separados por una línea vacía. */
export function splitConsentText(text: string): { title: string; paragraphs: string[] } {
  const blocks = text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '')
  const [title = '', ...paragraphs] = blocks
  return { title, paragraphs }
}
