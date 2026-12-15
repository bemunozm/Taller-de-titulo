import { inlineToPlainText, parseInline } from './inline'
import { createSlugger } from './slug'
import { stripLawyerNotesFromSource } from './stripNotes'
import type {
  LegalBlock,
  LegalDocumentMeta,
  LegalHeading,
  LegalInline,
  LegalListItem,
  LegalSection,
  ParsedLegalDocument,
  TableAlign,
} from './types'

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const BLOCKQUOTE = /^ {0,3}>\s?(.*)$/
const LIST_MARKER = /^( *)([-*+]|\d{1,9}[.)])( +)(.*)$/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const CHECKBOX = /^\[( |x|X)\]\s+/
/** "1", "12", "A", "A.1", "2.1" al inicio de un título, seguido de punto y espacio. */
const HEADING_NUMBER = /^(\d+(?:\.\d+)*|[A-Z](?:\.\d+)?)\.\s+(.+)$/

type ListMarker = { indent: number; ordered: boolean; contentIndent: number; number: number; text: string }

function indentOf(line: string): number {
  return line.length - line.trimStart().length
}

function matchListMarker(line: string): ListMarker | null {
  const match = LIST_MARKER.exec(line)
  if (!match) {
    return null
  }
  const [, indentText, marker, spaces, text] = match
  const ordered = /\d/.test(marker[0])
  return {
    indent: indentText.length,
    ordered,
    contentIndent: indentText.length + marker.length + (spaces.length > 4 ? 1 : spaces.length),
    number: ordered ? Number.parseInt(marker, 10) : 1,
    text: spaces.length > 4 ? ' '.repeat(spaces.length - 1) + text : text,
  }
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const line = lines[index]
  const next = lines[index + 1]
  return line.includes('|') && next !== undefined && next.includes('-') && next.includes('|') && TABLE_SEPARATOR.test(next)
}

function splitTableRow(line: string): string[] {
  let text = line.trim()
  if (text.startsWith('|')) {
    text = text.slice(1)
  }
  if (text.endsWith('|') && !text.endsWith('\\|')) {
    text = text.slice(0, -1)
  }
  const cells: string[] = []
  let cell = ''
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\\' && text[index + 1] === '|') {
      cell += '|'
      index += 1
    } else if (text[index] === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += text[index]
    }
  }
  cells.push(cell.trim())
  return cells
}

function alignOf(separatorCell: string): TableAlign {
  const cell = separatorCell.trim()
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) {
    return 'center'
  }
  if (right) {
    return 'right'
  }
  return left ? 'left' : null
}

/** ¿Esta línea abre un bloque que puede cortar un párrafo en curso? */
function interruptsParagraph(lines: readonly string[], index: number): boolean {
  const line = lines[index]
  if (HEADING.test(line) || HR.test(line) || BLOCKQUOTE.test(line) || isTableStart(lines, index)) {
    return true
  }
  const marker = matchListMarker(line)
  // Como en CommonMark: una lista numerada solo corta un párrafo si empieza en 1.
  return marker !== null && marker.text.trim() !== '' && (!marker.ordered || marker.number === 1)
}

function parseListAt(lines: readonly string[], start: number, slug: (text: string) => string): [LegalBlock, number] {
  const first = matchListMarker(lines[start])
  if (first === null) {
    throw new Error('parseListAt exige una línea de lista')
  }
  const items: LegalListItem[] = []
  let index = start

  while (index < lines.length) {
    const marker = matchListMarker(lines[index])
    if (marker === null || marker.ordered !== first.ordered || marker.indent >= first.contentIndent) {
      break
    }

    const itemLines: string[] = [marker.text]
    index += 1
    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === '') {
        let next = index + 1
        while (next < lines.length && lines[next].trim() === '') {
          next += 1
        }
        if (next >= lines.length || indentOf(lines[next]) < marker.contentIndent) {
          break
        }
        itemLines.push('')
        index += 1
        continue
      }
      if (indentOf(line) < marker.contentIndent) {
        break
      }
      itemLines.push(line.slice(Math.min(indentOf(line), marker.contentIndent)))
      index += 1
    }

    let checked: boolean | null = null
    const checkbox = CHECKBOX.exec(itemLines[0])
    if (checkbox) {
      checked = checkbox[1] !== ' '
      itemLines[0] = itemLines[0].slice(checkbox[0].length)
    }
    items.push({ checked, children: parseBlockLines(itemLines, slug) })

    // Entre ítems puede haber líneas en blanco; si lo que sigue no es otro ítem de esta lista, la lista terminó.
    let probe = index
    while (probe < lines.length && lines[probe].trim() === '') {
      probe += 1
    }
    const upcoming = probe < lines.length ? matchListMarker(lines[probe]) : null
    if (upcoming === null || upcoming.ordered !== first.ordered || upcoming.indent >= first.contentIndent) {
      break
    }
    index = probe
  }

  return [{ type: 'list', ordered: first.ordered, start: first.number, items }, index]
}

function stripHeadingNumber(text: string): { number: string | null; text: string } {
  const match = HEADING_NUMBER.exec(text)
  return match ? { number: match[1], text: match[2] } : { number: null, text }
}

function parseBlockLines(lines: readonly string[], slug: (text: string) => string): LegalBlock[] {
  const blocks: LegalBlock[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (line.trim() === '') {
      index += 1
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      const level = heading[1].length as LegalHeading['level']
      const { number, text } = stripHeadingNumber(heading[2])
      const children = parseInline(text)
      const slugSource = inlineToPlainText(children).replace(/\s*\([^)]*\)\s*$/, '')
      blocks.push({ type: 'heading', level, id: slug(slugSource), number, children })
      index += 1
      continue
    }

    if (HR.test(line)) {
      blocks.push({ type: 'hr' })
      index += 1
      continue
    }

    if (BLOCKQUOTE.test(line)) {
      const inner: string[] = []
      while (index < lines.length) {
        const quoted = BLOCKQUOTE.exec(lines[index])
        if (!quoted) {
          break
        }
        inner.push(quoted[1])
        index += 1
      }
      blocks.push({ type: 'blockquote', children: parseBlockLines(inner, slug) })
      continue
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(line)
      const align = splitTableRow(lines[index + 1]).map(alignOf)
      index += 2
      const rows: LegalInline[][][] = []
      while (index < lines.length && lines[index].trim() !== '' && lines[index].includes('|')) {
        const cells = splitTableRow(lines[index])
        rows.push(header.map((_, column) => parseInline(cells[column] ?? '')))
        index += 1
      }
      blocks.push({
        type: 'table',
        header: header.map((cell) => parseInline(cell)),
        align: header.map((_, column) => align[column] ?? null),
        rows,
      })
      continue
    }

    const marker = matchListMarker(line)
    if (marker !== null && marker.text.trim() !== '') {
      const [list, next] = parseListAt(lines, index, slug)
      blocks.push(list)
      index = next
      continue
    }

    const paragraph: string[] = [line.trim()]
    index += 1
    while (index < lines.length && lines[index].trim() !== '' && !interruptsParagraph(lines, index)) {
      paragraph.push(lines[index].trim())
      index += 1
    }
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) })
  }

  return blocks
}

/** Bloques de un Markdown, sin quitar nada. Los ids de los títulos son únicos dentro de la llamada. */
export function parseBlocks(source: string): LegalBlock[] {
  return parseBlockLines(source.replace(/\r\n?/g, '\n').split('\n'), createSlugger())
}

function splitLines(children: readonly LegalInline[]): LegalInline[][] {
  const lines: LegalInline[][] = [[]]
  for (const node of children) {
    if (node.type === 'break') {
      lines.push([])
    } else {
      lines[lines.length - 1].push(node)
    }
  }
  return lines
}

/** Quita la etiqueta ("Vigente desde:") del inicio de una línea y devuelve el valor, o `null` si no empieza con ella. */
function stripLabel(line: readonly LegalInline[], label: RegExp): LegalInline[] | null {
  const match = label.exec(inlineToPlainText(line))
  if (!match) {
    return null
  }
  let remaining = match[0].length
  const value: LegalInline[] = []
  for (const node of line) {
    if (remaining <= 0) {
      value.push(node)
      continue
    }
    const length = inlineToPlainText([node]).length
    if (length <= remaining) {
      remaining -= length
      continue
    }
    value.push(node.type === 'text' ? { type: 'text', value: node.value.slice(remaining) } : node)
    remaining = 0
  }
  return value.length > 0 ? value : null
}

const VERSION_LINE = /^Versión\s+(\d+(?:\.\d+)*)/
const EFFECTIVE_LINE = /^Vigente desde:\s*/
const FRAMEWORK_LINE = /^Marco:\s*/

/**
 * Separa título y líneas de encabezado ("Versión", "Vigente desde", "Marco") del cuerpo. Las líneas reconocidas se
 * sacan de los bloques para que la vista las pinte como meta del documento y no como texto suelto.
 */
function extractMeta(blocks: LegalBlock[]): { meta: LegalDocumentMeta; body: LegalBlock[] } {
  const title = blocks.find((block): block is LegalHeading => block.type === 'heading' && block.level === 1)
  const meta: LegalDocumentMeta = {
    title: title ? inlineToPlainText(title.children) : '',
    version: null,
    effectiveFrom: null,
    framework: null,
  }

  const body: LegalBlock[] = []
  let inHeader = false
  for (const block of blocks) {
    if (block === title) {
      inHeader = true
      continue
    }
    if (inHeader && block.type === 'paragraph') {
      const remaining: LegalInline[][] = []
      for (const line of splitLines(block.children)) {
        const text = inlineToPlainText(line).trim()
        const version = VERSION_LINE.exec(text)
        if (version && meta.version === null) {
          meta.version = version[1]
          continue
        }
        const effective = stripLabel(line, EFFECTIVE_LINE)
        if (effective && meta.effectiveFrom === null) {
          meta.effectiveFrom = effective
          continue
        }
        const framework = stripLabel(line, FRAMEWORK_LINE)
        if (framework && meta.framework === null) {
          meta.framework = framework
          continue
        }
        remaining.push(line)
      }
      if (remaining.some((line) => line.length > 0)) {
        const children: LegalInline[] = []
        remaining.forEach((line, position) => {
          if (position > 0) {
            children.push({ type: 'break' })
          }
          children.push(...line)
        })
        body.push({ type: 'paragraph', children })
      }
      continue
    }
    inHeader = false
    body.push(block)
  }
  return { meta, body }
}

function trimRules(blocks: readonly LegalBlock[]): LegalBlock[] {
  let start = 0
  let end = blocks.length
  while (start < end && blocks[start].type === 'hr') {
    start += 1
  }
  while (end > start && blocks[end - 1].type === 'hr') {
    end -= 1
  }
  return blocks.slice(start, end)
}

/** Divide los bloques en introducción + secciones (cada `##` abre una). */
export function splitSections(blocks: readonly LegalBlock[]): { preface: LegalBlock[]; sections: LegalSection[] } {
  const preface: LegalBlock[] = []
  const sections: LegalSection[] = []
  let current: { heading: LegalHeading; blocks: LegalBlock[] } | null = null
  for (const block of blocks) {
    if (block.type === 'heading' && block.level === 2) {
      current = { heading: block, blocks: [] }
      sections.push(current)
    } else if (current) {
      current.blocks.push(block)
    } else {
      preface.push(block)
    }
  }
  return {
    preface: trimRules(preface),
    sections: sections.map((section) => ({ heading: section.heading, blocks: trimRules(section.blocks) })),
  }
}

/**
 * Documento completo: sin notas para revisión legal (`stripLawyerNotesFromSource`), con el encabezado separado del cuerpo y dividido en secciones.
 * Los marcadores `[[CLAVE]]` siguen en el árbol; se resuelven al pintar, con la configuración vigente.
 */
export function parseLegalMarkdown(source: string): ParsedLegalDocument {
  const { meta, body } = extractMeta(parseBlocks(stripLawyerNotesFromSource(source)))
  return { meta, ...splitSections(body) }
}
