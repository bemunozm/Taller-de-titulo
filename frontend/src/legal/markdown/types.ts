/**
 * AST del subconjunto de Markdown que usan los documentos legales. Es un tipo cerrado a propósito: el renderer
 * solo sabe pintar estos nodos, así que ningún texto del `.md` puede inyectar HTML.
 */

export type LegalInline =
  | { type: 'text'; value: string }
  | { type: 'strong'; children: LegalInline[] }
  | { type: 'em'; children: LegalInline[] }
  | { type: 'code'; value: string }
  | { type: 'link'; href: string; children: LegalInline[] }
  /** `[[CLAVE]]`: dato que se completa por configuración (`VITE_LEGAL_PARTIES`). */
  | { type: 'placeholder'; key: string }
  | { type: 'break' }

export type TableAlign = 'left' | 'center' | 'right' | null

export interface LegalListItem {
  /** `null`: ítem normal; `false`/`true`: casilla `- [ ]` / `- [x]` (solo visual). */
  checked: boolean | null
  children: LegalBlock[]
}

export type LegalBlock =
  | {
      type: 'heading'
      level: 1 | 2 | 3 | 4 | 5 | 6
      /** Ancla estable (acentos normalizados, sin repetirse dentro del documento). */
      id: string
      /** Numeración inicial ("1", "A", "A.1") separada del texto, o `null`. */
      number: string | null
      children: LegalInline[]
    }
  | { type: 'paragraph'; children: LegalInline[] }
  | { type: 'list'; ordered: boolean; start: number; items: LegalListItem[] }
  | { type: 'table'; header: LegalInline[][]; align: TableAlign[]; rows: LegalInline[][][] }
  | { type: 'blockquote'; children: LegalBlock[] }
  | { type: 'hr' }

export type LegalHeading = Extract<LegalBlock, { type: 'heading' }>

export interface LegalSection {
  heading: LegalHeading
  blocks: LegalBlock[]
}

/** Líneas de encabezado del documento ("Versión", "Vigente desde", "Marco"). */
export interface LegalDocumentMeta {
  title: string
  /** "6.0", o `null` si el encabezado no la trae. */
  version: string | null
  effectiveFrom: LegalInline[] | null
  framework: LegalInline[] | null
}

export interface ParsedLegalDocument {
  meta: LegalDocumentMeta
  /** Bloques antes de la primera sección (introducción). */
  preface: LegalBlock[]
  sections: LegalSection[]
}
