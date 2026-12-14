import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { LEGAL_PLACEHOLDER_LABELS, isContractOnlyKey } from './legalConfig'
import {
  LEGAL_DOCUMENTS,
  findLegalDocumentByFileName,
  getParsedLegalDocument,
  readMarkdownVersion,
  type LegalDocumentDefinition,
} from './legalDocuments'
import { applyLegalTokens, findLegalTokens, LEGAL_TOKENS } from './legalTokens'
import { LEGAL_DOCUMENT_ROUTES, TERMS_VERSION } from './legalVersions'
import { LegalBlocks } from './markdown/LegalBlocks'
import { LegalInlines } from './markdown/LegalInlines'
import { inlineToPlainText } from './markdown/inline'
import { parseBlocks } from './markdown/parser'
import { LegalRenderContext } from './markdown/renderContext'
import type { LegalBlock, LegalInline } from './markdown/types'

// Los siete .md tal como están en disco, sin pasar por el registro: así el test no depende de lo que se le registre.
const RAW_FILES = import.meta.glob('./documents/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

function renderDocument(document: LegalDocumentDefinition, parties: Record<string, string> = {}): HTMLElement {
  const parsed = getParsedLegalDocument(document.slug)
  const { container } = render(
    <MemoryRouter>
      <LegalRenderContext.Provider
        value={{
          parties,
          embedded: false,
          resolveDocument: (fileName) => {
            const found = findLegalDocumentByFileName(fileName)
            return found ? { route: found.route, title: found.title } : undefined
          },
        }}
      >
        <header>
          <LegalInlines nodes={[...(parsed.meta.effectiveFrom ?? []), ...(parsed.meta.framework ?? [])]} />
        </header>
        <LegalBlocks blocks={parsed.preface} />
        {parsed.sections.map((section) => (
          <LegalBlocks key={section.heading.id} blocks={[section.heading, ...section.blocks]} />
        ))}
      </LegalRenderContext.Provider>
    </MemoryRouter>,
  )
  return container
}

function collectInlines(blocks: readonly LegalBlock[], visit: (node: LegalInline) => void): void {
  const walk = (nodes: readonly LegalInline[]) => {
    for (const node of nodes) {
      visit(node)
      if (node.type === 'strong' || node.type === 'em' || node.type === 'link') walk(node.children)
    }
  }
  for (const block of blocks) {
    if (block.type === 'heading' || block.type === 'paragraph') walk(block.children)
    else if (block.type === 'list') block.items.forEach((item) => collectInlines(item.children, visit))
    else if (block.type === 'blockquote') collectInlines(block.children, visit)
    else if (block.type === 'table') {
      block.header.forEach(walk)
      block.rows.forEach((row) => row.forEach(walk))
    }
  }
}

function allBlocks(document: LegalDocumentDefinition): LegalBlock[] {
  const parsed = getParsedLegalDocument(document.slug)
  return [...parsed.preface, ...parsed.sections.flatMap((section) => [section.heading, ...section.blocks])]
}

describe('registro de documentos legales', () => {
  it('registra los siete documentos, cada uno con su archivo, su ruta única y su descripción', () => {
    expect(LEGAL_DOCUMENTS).toHaveLength(7)
    expect(Object.keys(RAW_FILES)).toHaveLength(7)
    expect(new Set(LEGAL_DOCUMENTS.map((document) => document.slug)).size).toBe(7)
    expect(new Set(LEGAL_DOCUMENTS.map((document) => document.route)).size).toBe(7)
    for (const document of LEGAL_DOCUMENTS) {
      expect(RAW_FILES[`./documents/${document.fileName}`], `${document.fileName} no existe`).toBeTruthy()
      expect(document.route).toBe(LEGAL_DOCUMENT_ROUTES[document.slug])
      expect(document.title.length).toBeGreaterThan(5)
      expect(document.description.length).toBeGreaterThan(20)
      expect(document.audience.length).toBeGreaterThan(5)
    }
  })

  it('la política conserva /privacy-policy (los carteles y códigos QR ya apuntan ahí)', () => {
    expect(LEGAL_DOCUMENT_ROUTES.privacidad).toBe('/privacy-policy')
  })

  it('la versión registrada de cada documento es la de su encabezado "Versión X"', () => {
    for (const document of LEGAL_DOCUMENTS) {
      expect(readMarkdownVersion(RAW_FILES[`./documents/${document.fileName}`]), document.fileName).toBe(document.version)
      expect(getParsedLegalDocument(document.slug).meta.version, document.fileName).toBe(document.version)
    }
  })

  it('las constantes que usa la aceptación coinciden con los textos', () => {
    const byFile = (name: string) => LEGAL_DOCUMENTS.find((document) => document.fileName.startsWith(name))
    expect(byFile('01')?.version).toBe(PRIVACY_POLICY_VERSION)
    expect(byFile('02')?.version).toBe(TERMS_VERSION)
  })
})

describe.each(LEGAL_DOCUMENTS.map((document) => [document.fileName, document] as const))('%s', (_fileName, document) => {
  const raw = RAW_FILES[`./documents/${document.fileName}`]

  it('todo {{token}} del texto existe: ninguno llega sin resolver', () => {
    for (const token of findLegalTokens(raw)) {
      expect(LEGAL_TOKENS, `{{${token}}}`).toHaveProperty([token])
    }
    expect(applyLegalTokens(raw, { strict: true })).not.toMatch(/\{\{|\}\}/)
    expect(JSON.stringify(allBlocks(document))).not.toMatch(/\{\{|\}\}/)
  })

  it('no muestra ninguna nota para revisión legal', () => {
    // Solo las notas ("Nota para revisión legal…"): 01 §4 cita en una celda "su nota para revisión legal", que es texto del documento.
    expect(JSON.stringify(allBlocks(document))).not.toMatch(/Nota para revisión legal/)
    expect(renderDocument(document).textContent ?? '').not.toMatch(/Nota para revisión legal/)
  })

  it('el título del texto es el H1 (no se repite en el cuerpo) y las líneas de encabezado no quedan sueltas', () => {
    const { meta } = getParsedLegalDocument(document.slug)
    expect(meta.title.length).toBeGreaterThan(5)
    expect(meta.version).toBe(document.version)
    const body = allBlocks(document)
    expect(body.some((block) => block.type === 'heading' && block.level === 1)).toBe(false)
    const text = renderDocument(document).textContent ?? ''
    expect(text).not.toMatch(/Versión \d+\.\d+ \(borrador/)
    expect(text).not.toContain('Vigente desde:')
  })

  it('no deja marcas de Markdown sin interpretar (**, `, [[, ](, | de tabla)', () => {
    const container = renderDocument(document)
    const text = container.textContent ?? ''
    expect(text).not.toContain('**')
    expect(text).not.toContain('`')
    expect(text).not.toContain('[[')
    expect(text).not.toContain('](')
    expect(container.querySelectorAll('td, th').length > 0 || !raw.includes('|---')).toBe(true)
  })

  it('todo marcador [[CLAVE]] tiene etiqueta legible (el aviso "Por completar" nombra el dato)', () => {
    const keys = new Set<string>()
    collectInlines(allBlocks(document), (node) => {
      if (node.type === 'placeholder') keys.add(node.key)
    })
    for (const key of keys) {
      expect(LEGAL_PLACEHOLDER_LABELS, `falta la etiqueta de [[${key}]]`).toHaveProperty([key])
    }
  })

  it('sin configuración cada marcador es un aviso "Por completar" visible; con ella no queda ninguno', () => {
    const keys = new Set<string>()
    collectInlines(allBlocks(document), (node) => {
      if (node.type === 'placeholder') keys.add(node.key)
    })
    const bare = renderDocument(document)
    // Los datos del contrato firmado no están "por completar": son otra marca.
    const configurable = [...keys].filter((key) => !isContractOnlyKey(key))
    expect(bare.querySelectorAll('[data-legal-pending]').length > 0).toBe(configurable.length > 0)
    expect(bare.querySelectorAll('[data-legal-contract]').length > 0).toBe(keys.size > configurable.length)

    const everything = Object.fromEntries(Object.keys(LEGAL_PLACEHOLDER_LABELS).map((key) => [key, `valor ${key}`]))
    const filled = renderDocument(document, everything)
    expect(filled.querySelectorAll('[data-legal-pending]')).toHaveLength(0)
    expect(filled.textContent ?? '').not.toContain('Por completar')
  })

  it('todo enlace entre documentos (.md) apunta a una ruta de la aplicación', () => {
    const container = renderDocument(document)
    const hrefs = [...container.querySelectorAll('a[href]')].map((anchor) => anchor.getAttribute('href') ?? '')
    const routes = new Set<string>(Object.values(LEGAL_DOCUMENT_ROUTES))
    for (const href of hrefs) {
      expect(href, href).not.toMatch(/\.md/)
      if (href.startsWith('/')) expect(routes.has(href.split('#')[0]), href).toBe(true)
    }
    collectInlines(allBlocks(document), (node) => {
      if (node.type === 'link' && /\.md(#|$)/.test(node.href)) {
        expect(findLegalDocumentByFileName(node.href.split('#')[0]), node.href).toBeDefined()
      }
    })
  })

  it('las únicas referencias a archivos .md que quedan sin enlazar son a documentos no publicados', () => {
    const container = renderDocument(document)
    const leftovers = [...container.querySelectorAll('code')].map((code) => code.textContent ?? '').filter((text) => text.endsWith('.md'))
    for (const name of leftovers) {
      expect(findLegalDocumentByFileName(name), `${name} es un documento publicado pero no se enlazó`).toBeUndefined()
    }
  })

  it('los ids de los títulos no se repiten', () => {
    const ids: string[] = []
    const collect = (blocks: readonly LegalBlock[]) => {
      for (const block of blocks) {
        if (block.type === 'heading') ids.push(block.id)
        if (block.type === 'blockquote') collect(block.children)
        if (block.type === 'list') block.items.forEach((item) => collect(item.children))
      }
    }
    collect(allBlocks(document))
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })
})

describe('documentos concretos', () => {
  it('la política es una portada de resumen + 16 secciones numeradas con las anclas históricas disponibles', () => {
    const document = LEGAL_DOCUMENTS.find((candidate) => candidate.slug === 'privacidad')
    if (!document) throw new Error('falta la política')
    const parsed = getParsedLegalDocument('privacidad')
    expect(parsed.sections[0].heading.id).toBe('resumen-en-1-minuto')
    expect(parsed.sections).toHaveLength(17)
    const ids = new Set(parsed.sections.map((section) => section.heading.id))
    for (const [oldId, newId] of Object.entries(document.anchorAliases ?? {})) {
      expect(ids.has(newId), `${oldId} → ${newId}`).toBe(true)
    }
  })

  it('la autorización del rostro trae sus dos casillas como dibujo, sin inputs', () => {
    const container = renderDocument(LEGAL_DOCUMENTS.find((candidate) => candidate.slug === 'autorizacion-biometrica') as LegalDocumentDefinition)
    expect(container.querySelectorAll('input')).toHaveLength(0)
    expect(container.querySelectorAll('[role="img"][aria-label="Casilla sin marcar"]')).toHaveLength(2)
  })

  it('los plazos de la política salen de las constantes: la tabla muestra el valor y no un número fijo del .md', () => {
    const container = renderDocument(LEGAL_DOCUMENTS.find((candidate) => candidate.slug === 'privacidad') as LegalDocumentDefinition)
    const text = container.textContent ?? ''
    expect(text).toContain(`${LEGAL_TOKENS['retention.images']} días`)
    expect(text).toContain(`${LEGAL_TOKENS['retention.audit']} días`)
    expect(text).toContain(`más de ${LEGAL_TOKENS.r2LifecycleDays} días`)
  })

  it('el aviso del kiosko de 06 coincide con el que muestra la aplicación', async () => {
    const { getKioskPrivacyNoticeParts } = await import('@/helpers/kioskPrivacyNotice')
    const notices = RAW_FILES['./documents/06-avisos-y-carteles.md']
    // Las tres primeras oraciones salen del texto propuesto (C.1), sin el formato Markdown.
    const section = notices.slice(notices.indexOf('### C.1'), notices.indexOf('## D.'))
    const plain = inlineToPlainText(parseBlocks(applyLegalTokens(section)).flatMap((block) => (block.type === 'blockquote' ? block.children : [])).flatMap((block) => (block.type === 'list' ? block.items.flatMap((item) => item.children) : [])).flatMap((block) => (block.type === 'paragraph' ? block.children : [])))
    const parts = getKioskPrivacyNoticeParts({})
    for (const part of parts.slice(0, 3)) {
      expect(plain.replace(/\s+/g, ' ')).toContain(part.replace(/\s+/g, ' '))
    }
  })
})
