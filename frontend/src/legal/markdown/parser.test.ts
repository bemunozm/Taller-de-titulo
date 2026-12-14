import { describe, expect, it } from 'vitest'
import { inlineToPlainText, parseInline } from './inline'
import { parseBlocks, parseLegalMarkdown } from './parser'
import { createSlugger, slugify } from './slug'
import { stripLawyerNotesFromSource } from './stripNotes'
import type { LegalBlock } from './types'

/** Texto plano de un título o párrafo. */
function textOf(block: LegalBlock): string {
  if (block.type !== 'heading' && block.type !== 'paragraph') throw new Error(`${block.type} no tiene texto en línea`)
  return inlineToPlainText(block.children)
}

function firstBlock(source: string): LegalBlock {
  const [block] = parseBlocks(source)
  if (!block) throw new Error('sin bloques')
  return block
}

describe('slugify', () => {
  it('normaliza acentos, signos y espacios', () => {
    expect(slugify('Cómo protegemos los datos')).toBe('como-protegemos-los-datos')
    expect(slugify('¿Qué datos tratamos? (art. 14 ter d)')).toBe('que-datos-tratamos-art-14-ter-d')
    expect(slugify('Reconocimiento facial: solo con tu autorización')).toBe('reconocimiento-facial-solo-con-tu-autorizacion')
    expect(slugify('Sofía & Niños')).toBe('sofia-y-ninos')
  })

  it('no repite ids dentro de un documento', () => {
    const slug = createSlugger()
    expect(slug('Texto del cartel')).toBe('texto-del-cartel')
    expect(slug('Texto del cartel')).toBe('texto-del-cartel-2')
    expect(slug('Texto del cartel')).toBe('texto-del-cartel-3')
    expect(slug('???')).toBe('seccion')
  })

  it('compara contra el conjunto final: "X", "X 2", "X" no chocan', () => {
    const slug = createSlugger()
    const ids = [slug('X'), slug('X 2'), slug('X'), slug('X'), slug('X 2')]
    expect(ids).toEqual(['x', 'x-2', 'x-3', 'x-4', 'x-2-2'])
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('parseInline', () => {
  it('negrita, cursiva y código', () => {
    expect(parseInline('a **b** c *d* `e`')).toEqual([
      { type: 'text', value: 'a ' },
      { type: 'strong', children: [{ type: 'text', value: 'b' }] },
      { type: 'text', value: ' c ' },
      { type: 'em', children: [{ type: 'text', value: 'd' }] },
      { type: 'text', value: ' ' },
      { type: 'code', value: 'e' },
    ])
  })

  it('negrita con cursiva anidada y marcador dentro', () => {
    const [strong] = parseInline('**Responsable: *la comunidad* [[COMUNIDAD_NOMBRE]]**')
    expect(strong).toMatchObject({ type: 'strong' })
    expect(inlineToPlainText([strong])).toBe('Responsable: la comunidad [[COMUNIDAD_NOMBRE]]')
  })

  it('marcadores [[CLAVE]]', () => {
    expect(parseInline('RUT [[COMUNIDAD_RUT]].')).toEqual([
      { type: 'text', value: 'RUT ' },
      { type: 'placeholder', key: 'COMUNIDAD_RUT' },
      { type: 'text', value: '.' },
    ])
    // Una clave en minúsculas o con corchetes sueltos no es marcador.
    expect(parseInline('[[nada]] [QR] [ ]')).toEqual([{ type: 'text', value: '[[nada]] [QR] [ ]' }])
  })

  it('enlaces [texto](destino)', () => {
    expect(parseInline('ver [la política](01-politica-de-privacidad.md#derechos) hoy')).toEqual([
      { type: 'text', value: 'ver ' },
      { type: 'link', href: '01-politica-de-privacidad.md#derechos', children: [{ type: 'text', value: 'la política' }] },
      { type: 'text', value: ' hoy' },
    ])
  })

  it('saltos de línea blandos y escapes', () => {
    expect(parseInline('uno\ndos')).toEqual([{ type: 'text', value: 'uno' }, { type: 'break' }, { type: 'text', value: 'dos' }])
    expect(parseInline('a \\* b \\[x\\]')).toEqual([{ type: 'text', value: 'a * b [x]' }])
  })

  it('un asterisco o negrita sin cierre queda como texto', () => {
    expect(inlineToPlainText(parseInline('2 * 3 y **sin cierre'))).toBe('2 * 3 y **sin cierre')
  })

  it('NO interpreta HTML: es texto', () => {
    expect(parseInline('<script>alert(1)</script> & <b>x</b>')).toEqual([
      { type: 'text', value: '<script>alert(1)</script> & <b>x</b>' },
    ])
  })
})

describe('parseBlocks', () => {
  it('títulos con numeración separada e ids estables', () => {
    const blocks = parseBlocks('# Título\n\n## 1. Quién es el responsable (art. 14 ter b y c)\n\n### A.1 Texto del cartel\n\n## A. Cartel de acceso')
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1, number: null, id: 'titulo' })
    expect(blocks[1]).toMatchObject({ type: 'heading', level: 2, number: '1', id: 'quien-es-el-responsable' })
    expect(textOf(blocks[1])).toBe('Quién es el responsable (art. 14 ter b y c)')
    expect(blocks[2]).toMatchObject({ level: 3, number: null, id: 'a-1-texto-del-cartel' })
    expect(blocks[3]).toMatchObject({ level: 2, number: 'A', id: 'cartel-de-acceso' })
  })

  it('párrafos: las líneas seguidas son saltos; una línea en blanco separa', () => {
    const blocks = parseBlocks('**Responsable:** uno\n**Contacto:** dos\n\nOtro párrafo')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ type: 'paragraph' })
    expect(textOf(blocks[0])).toBe('Responsable: uno Contacto: dos')
  })

  it('regla horizontal', () => {
    expect(parseBlocks('a\n\n---\n\nb').map((block) => block.type)).toEqual(['paragraph', 'hr', 'paragraph'])
  })

  it('listas con viñetas y numeradas, incluso anidadas', () => {
    const block = firstBlock(
      '- uno\n  - uno.a\n  - uno.b\n    1. profundo\n- dos\n\n1. primero\n2. segundo',
    )
    expect(block).toMatchObject({ type: 'list', ordered: false })
    if (block.type !== 'list') throw new Error()
    expect(block.items).toHaveLength(2)
    const nested = block.items[0].children[1]
    expect(nested).toMatchObject({ type: 'list', ordered: false })
    if (nested.type !== 'list') throw new Error()
    expect(nested.items).toHaveLength(2)
    expect(nested.items[1].children[1]).toMatchObject({ type: 'list', ordered: true })

    const blocks = parseBlocks('- uno\n\n1. primero\n2. segundo')
    expect(blocks.map((b) => b.type)).toEqual(['list', 'list'])
    expect(blocks[1]).toMatchObject({ ordered: true, start: 1 })
  })

  it('una lista numerada conserva su número inicial y una lista corta un párrafo', () => {
    expect(parseBlocks('3. tres\n4. cuatro')[0]).toMatchObject({ type: 'list', ordered: true, start: 3 })
    // "Párrafo:\n- ítem": la viñeta corta el párrafo (cartel con lista dentro de una cita).
    const blocks = parseBlocks('Por tu seguridad:\n- **graba** imágenes\n- lee patentes')
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'list'])
  })

  it('"2.2. Texto" es un párrafo, no una lista', () => {
    expect(firstBlock('2.2. Al aceptar, el sistema guarda la versión.')).toMatchObject({ type: 'paragraph' })
  })

  it('casillas "- [ ]" y "- [x]"', () => {
    const block = firstBlock('- [ ] **Soy mayor de 18 años**\n- [x] Listo')
    if (block.type !== 'list') throw new Error()
    expect(block.items.map((item) => item.checked)).toEqual([false, true])
    expect(textOf(block.items[0].children[0])).toBe('Soy mayor de 18 años')
  })

  it('tablas con formato inline, alineación y celdas vacías', () => {
    const block = firstBlock('| Dato | Plazo |\n|:---|---:|\n| **Imágenes** con `x` | 30 días |\n| Solo una |')
    if (block.type !== 'table') throw new Error('no es tabla')
    expect(block.align).toEqual(['left', 'right'])
    expect(block.header.map(inlineToPlainText)).toEqual(['Dato', 'Plazo'])
    expect(block.rows).toHaveLength(2)
    expect(block.rows[0][0][0]).toMatchObject({ type: 'strong' })
    expect(block.rows[0][0][2]).toMatchObject({ type: 'code', value: 'x' })
    expect(inlineToPlainText(block.rows[1][1])).toBe('')
  })

  it('tabla de dato y valor con encabezado vacío', () => {
    const block = firstBlock('| | |\n|---|---|\n| **Responsable** | [[COMUNIDAD_NOMBRE]] |')
    if (block.type !== 'table') throw new Error('no es tabla')
    expect(block.header.every((cell) => cell.length === 0)).toBe(true)
    expect(block.rows[0][1]).toEqual([{ type: 'placeholder', key: 'COMUNIDAD_NOMBRE' }])
  })

  it('citas con párrafos y listas dentro', () => {
    const block = firstBlock('> **AVISO**\n>\n> Por tu seguridad:\n> - graba\n> - lee\n>\n> [QR] política')
    if (block.type !== 'blockquote') throw new Error()
    expect(block.children.map((child) => child.type)).toEqual(['paragraph', 'paragraph', 'list', 'paragraph'])
  })
})

describe('notas para revisión legal', () => {
  const source = `# Doc

> **Nota para revisión legal:** confirmar el artículo.

Texto visible.

> **Nota para revisión legal (punto crítico):** una opción larga.
> - (a) uno
> - (b) dos
>
> Mientras tanto.

> Cita normal.

- ítem
  > **Nota para revisión legal:** dentro de una lista.

## Sección

> nota para revisión legal sin negrita
`

  it('se quitan todas, también con paréntesis, con listas dentro y dentro de ítems', () => {
    const stripped = stripLawyerNotesFromSource(source)
    expect(stripped).not.toMatch(/revisión legal/i)
    const text = JSON.stringify(parseBlocks(stripped))
    expect(text).not.toMatch(/revisión legal/i)
    expect(text).not.toContain('punto crítico')
    expect(text).toContain('Texto visible.')
    expect(text).toContain('Cita normal.')
  })

  it('conserva la cita normal y las líneas vecinas, sin dejar dos líneas en blanco seguidas', () => {
    const stripped = stripLawyerNotesFromSource('a\n\n> **Nota para revisión legal:** x\n> - uno\n\nb\n\n> cita\n')
    expect(stripped).toBe('a\n\nb\n\n> cita\n')
  })

  it('tolera saltos de línea de Windows', () => {
    expect(stripLawyerNotesFromSource('a\r\n\r\n> **Nota para revisión legal:** x\r\n\r\nb')).toBe('a\n\nb')
  })

  it('parseLegalMarkdown las quita por defecto', () => {
    expect(JSON.stringify(parseLegalMarkdown(source))).not.toMatch(/revisión legal/i)
  })
})

describe('parseLegalMarkdown', () => {
  const source = `# Política de ejemplo

**Versión 6.0 (borrador para revisión legal)**
**Vigente desde:** [[FECHA_VIGENCIA]]
**Marco:** Ley 19.628 y Ley 21.719.

Entrada.

---

## 1. Primera

Cuerpo uno.

---

## 2. Segunda

Cuerpo dos.
`

  it('separa título, versión, vigencia y marco del cuerpo', () => {
    const { meta, preface, sections } = parseLegalMarkdown(source)
    expect(meta.title).toBe('Política de ejemplo')
    expect(meta.version).toBe('6.0')
    expect(meta.effectiveFrom).toEqual([{ type: 'placeholder', key: 'FECHA_VIGENCIA' }])
    expect(inlineToPlainText(meta.framework ?? [])).toBe('Ley 19.628 y Ley 21.719.')
    // Ninguna línea de encabezado queda como texto suelto, ni quedan reglas colgando.
    expect(JSON.stringify(preface)).not.toContain('Versión')
    expect(JSON.stringify(preface)).not.toContain('Vigente desde')
    expect(preface.map((block) => block.type)).toEqual(['paragraph'])
    expect(sections.map((section) => section.heading.id)).toEqual(['primera', 'segunda'])
    expect(sections[0].blocks.map((block) => block.type)).toEqual(['paragraph'])
  })

  it('"Marco:" sin negrita en un párrafo propio también es meta', () => {
    const { meta, preface } = parseLegalMarkdown('# T\n\n**Versión 1.0**\n**Vigente desde:** hoy\n\nMarco: Ley X.\n\nIntro')
    expect(meta.version).toBe('1.0')
    expect(inlineToPlainText(meta.framework ?? [])).toBe('Ley X.')
    expect(preface).toHaveLength(1)
  })

  it('un documento sin encabezado de versión sigue funcionando', () => {
    const { meta, sections } = parseLegalMarkdown('# Solo título\n\n## A\n\ntexto')
    expect(meta).toMatchObject({ title: 'Solo título', version: null, effectiveFrom: null, framework: null })
    expect(sections).toHaveLength(1)
  })
})
