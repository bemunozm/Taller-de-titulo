import { PrinterIcon } from '@heroicons/react/20/solid'
import { useLocation } from 'react-router-dom'
import { LegalPageShell } from '@/components/legal/LegalPageShell'
import { LegalSectionView } from '@/components/legal/LegalSectionView'
import { useLegalRenderValue } from '@/components/legal/useLegalRenderValue'
import { PolicyToc, type TocSection } from '@/components/privacy/PolicyToc'
import { useScrollToHash } from '@/hooks/useScrollToHash'
import { getLegalDocument, getParsedLegalDocument, type LegalDocumentSlug } from '@/legal/legalDocuments'
import { LegalBlocks } from '@/legal/markdown/LegalBlocks'
import { LegalInlines } from '@/legal/markdown/LegalInlines'
import { LegalRenderContext } from '@/legal/markdown/renderContext'
import { inlineToPlainText } from '@/legal/markdown/inline'
import type { LegalBlock, LegalSection } from '@/legal/markdown/types'

/** Ancla de la sección que se muestra destacada arriba, como resumen (solo la política la trae). */
const SUMMARY_SECTION_ID = 'resumen-en-1-minuto'

/** El texto del título sin la cita legal al final: "Tus derechos (art. 14 ter f)" → "Tus derechos". */
function tocTitle(section: LegalSection): string {
  return inlineToPlainText(section.heading.children).replace(/\s*\(arts?\.[^)]*\)\s*$/i, '')
}

function collectBlockIds(blocks: readonly LegalBlock[], ids: string[]): void {
  for (const block of blocks) {
    if (block.type === 'heading') {
      ids.push(block.id)
    } else if (block.type === 'blockquote') {
      collectBlockIds(block.children, ids)
    }
  }
}

function collectIds(sections: readonly LegalSection[]): string[] {
  const ids: string[] = []
  for (const section of sections) {
    ids.push(section.heading.id)
    collectBlockIds(section.blocks, ids)
  }
  return ids
}

interface LegalDocumentViewProps {
  slug: LegalDocumentSlug
}

/**
 * Documento legal público (sin sesión) renderizado desde su Markdown: encabezado con versión y vigencia, índice,
 * texto y botón de imprimir. Una sola vista para los siete documentos; la política de privacidad además destaca
 * su "Resumen en 1 minuto" arriba.
 */
export function LegalDocumentView({ slug }: LegalDocumentViewProps) {
  const definition = getLegalDocument(slug)
  const parsed = getParsedLegalDocument(slug)
  const renderValue = useLegalRenderValue(definition, false)
  const { hash } = useLocation()

  const summary = parsed.sections.find((section) => section.heading.id === SUMMARY_SECTION_ID)
  const sections = parsed.sections.filter((section) => section !== summary)
  const tocSections: TocSection[] = sections.map((section) => ({
    id: section.heading.id,
    title: tocTitle(section),
    number: section.heading.number,
  }))
  useScrollToHash(hash, collectIds(parsed.sections), definition.anchorAliases)

  const version = parsed.meta.version ?? definition.version

  return (
    <LegalRenderContext.Provider value={renderValue}>
      <LegalPageShell footerLabel={`${definition.title}, versión ${version}`} printSheets={slug === 'avisos'}>
        <title>{`${definition.title} · Vigilia`}</title>

        <div className="mx-auto max-w-6xl px-5 pt-8 sm:px-8 sm:pt-12">
          <p className="text-xs font-semibold tracking-[0.14em] text-accent uppercase print:hidden">Ley 21.719 · Transparencia</p>
          <h1 className="mt-3 max-w-[34ch] text-3xl leading-[1.15] font-semibold tracking-[-0.025em] text-balance text-fg sm:text-4xl print:max-w-none print:text-3xl">
            {parsed.meta.title}
          </h1>
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3">
            <p className="text-sm text-fg-muted">
              <strong className="font-semibold text-fg">Versión {version}</strong>
              {parsed.meta.effectiveFrom !== null && (
                <>
                  {' · '}Vigente desde <LegalInlines nodes={parsed.meta.effectiveFrom} />
                </>
              )}
            </p>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 text-sm font-semibold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 print:hidden"
            >
              <PrinterIcon aria-hidden="true" className="size-4" />
              Imprimir
            </button>
          </div>
          {parsed.meta.framework !== null && (
            <p className="mt-4 max-w-[70ch] text-sm/6 text-pretty text-fg-muted">
              <span className="font-semibold text-fg">Marco: </span>
              <LegalInlines nodes={parsed.meta.framework} />
            </p>
          )}

          {summary !== undefined && (
            <section
              aria-labelledby={summary.heading.id}
              className="mt-10 rounded-2xl bg-surface-2/50 p-5 ring-1 ring-border sm:p-8"
            >
              <p className="text-xs font-semibold tracking-[0.14em] text-accent uppercase">En breve</p>
              <h2 id={summary.heading.id} tabIndex={-1} className="mt-1 text-2xl/8 font-semibold tracking-tight text-balance text-fg outline-none">
                <LegalInlines nodes={summary.heading.children} />
              </h2>
              <div className="mt-5 space-y-4 text-base/7 text-fg">
                <LegalBlocks blocks={summary.blocks} />
              </div>
            </section>
          )}
        </div>

        <div className="mx-auto max-w-6xl px-5 pt-10 pb-16 sm:px-8 lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-x-14 lg:pt-14 lg:pb-24 print:block print:pt-4">
          <PolicyToc sections={tocSections} label={`Índice: ${definition.title}`} />

          <article className="mt-10 max-w-[48rem] space-y-12 lg:mt-0 print:mt-0 print:max-w-none">
            {parsed.preface.length > 0 && (
              <div className="space-y-4 text-base/7 text-fg">
                <LegalBlocks blocks={parsed.preface} />
              </div>
            )}
            {sections.map((section) => (
              <LegalSectionView key={section.heading.id} section={section} />
            ))}
          </article>
        </div>
      </LegalPageShell>
    </LegalRenderContext.Provider>
  )
}
