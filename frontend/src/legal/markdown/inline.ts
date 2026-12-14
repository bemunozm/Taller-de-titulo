import type { LegalInline } from './types'

const PLACEHOLDER_AT = /\[\[([A-Z][A-Z0-9_]*)\]\]/y
const ESCAPABLE = '\\`*_[]()#>|{}'

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char)
}

/** Índice del `**` que cierra un énfasis fuerte abierto antes de `from`, o -1. */
function findStrongClose(src: string, from: number): number {
  let index = from
  while (index < src.length) {
    if (src[index] === '`') {
      const end = src.indexOf('`', index + 1)
      index = end === -1 ? index + 1 : end + 1
      continue
    }
    if (src.startsWith('**', index) && index > from && !isSpace(src[index - 1])) {
      return index
    }
    index += 1
  }
  return -1
}

/** Índice del `*` que cierra un énfasis simple abierto antes de `from`, saltando los `**` anidados. */
function findEmClose(src: string, from: number): number {
  let index = from
  while (index < src.length) {
    if (src[index] === '`') {
      const end = src.indexOf('`', index + 1)
      index = end === -1 ? index + 1 : end + 1
      continue
    }
    if (src.startsWith('**', index)) {
      const end = findStrongClose(src, index + 2)
      index = end === -1 ? index + 2 : end + 2
      continue
    }
    if (src[index] === '*' && index > from && !isSpace(src[index - 1])) {
      return index
    }
    index += 1
  }
  return -1
}

/** Índice del `]` que cierra el `[` de `open`, o -1. */
function findBracketClose(src: string, open: number): number {
  let depth = 0
  for (let index = open; index < src.length; index += 1) {
    const char = src[index]
    if (char === '\\') {
      index += 1
    } else if (char === '[') {
      depth += 1
    } else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
  }
  return -1
}

/**
 * Énfasis (`**`, `*`), código, enlaces `[texto](url)`, marcadores `[[CLAVE]]` y saltos de línea. Todo lo demás es
 * texto: los `<`, `&` y el HTML crudo se pintan tal cual, como texto, nunca como marcado.
 */
export function parseInline(source: string): LegalInline[] {
  const nodes: LegalInline[] = []
  let buffer = ''

  const flush = (): void => {
    if (buffer !== '') {
      nodes.push({ type: 'text', value: buffer })
      buffer = ''
    }
  }

  let index = 0
  while (index < source.length) {
    const char = source[index]

    if (char === '\\' && index + 1 < source.length && ESCAPABLE.includes(source[index + 1])) {
      buffer += source[index + 1]
      index += 2
      continue
    }

    if (char === '\n') {
      flush()
      nodes.push({ type: 'break' })
      index += 1
      continue
    }

    if (char === '[' && source[index + 1] === '[') {
      PLACEHOLDER_AT.lastIndex = index
      const match = PLACEHOLDER_AT.exec(source)
      if (match) {
        flush()
        nodes.push({ type: 'placeholder', key: match[1] })
        index += match[0].length
        continue
      }
    }

    if (char === '`') {
      const end = source.indexOf('`', index + 1)
      if (end > index + 1) {
        flush()
        nodes.push({ type: 'code', value: source.slice(index + 1, end) })
        index = end + 1
        continue
      }
    }

    if (char === '*' && source[index + 1] === '*' && !isSpace(source[index + 2])) {
      const end = findStrongClose(source, index + 2)
      if (end !== -1) {
        flush()
        nodes.push({ type: 'strong', children: parseInline(source.slice(index + 2, end)) })
        index = end + 2
        continue
      }
    }

    if (char === '*' && source[index + 1] !== '*' && !isSpace(source[index + 1])) {
      const end = findEmClose(source, index + 1)
      if (end !== -1 && source[end + 1] !== '*') {
        flush()
        nodes.push({ type: 'em', children: parseInline(source.slice(index + 1, end)) })
        index = end + 1
        continue
      }
    }

    if (char === '[') {
      const close = findBracketClose(source, index)
      if (close !== -1 && source[close + 1] === '(') {
        const hrefEnd = source.indexOf(')', close + 2)
        if (hrefEnd !== -1) {
          const href = source.slice(close + 2, hrefEnd).trim().split(/\s+/)[0] ?? ''
          flush()
          nodes.push({ type: 'link', href, children: parseInline(source.slice(index + 1, close)) })
          index = hrefEnd + 1
          continue
        }
      }
    }

    buffer += char
    index += 1
  }

  flush()
  return nodes
}

/** Texto plano de un fragmento (sin énfasis ni marcadores), para títulos, índices y comparaciones. */
export function inlineToPlainText(nodes: readonly LegalInline[]): string {
  return nodes
    .map((node): string => {
      switch (node.type) {
        case 'text':
        case 'code':
          return node.value
        case 'strong':
        case 'em':
        case 'link':
          return inlineToPlainText(node.children)
        case 'placeholder':
          return `[[${node.key}]]`
        case 'break':
          return ' '
      }
    })
    .join('')
}
