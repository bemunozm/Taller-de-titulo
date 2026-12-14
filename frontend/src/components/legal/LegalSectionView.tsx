import { LegalBlocks, LegalHeadingView } from '@/legal/markdown/LegalBlocks'
import type { LegalSection } from '@/legal/markdown/types'

/**
 * Una sección (`##`) del documento: encabezado con su ancla y el cuerpo. Los párrafos y listas quedan en ~70
 * caracteres por línea; tablas y tarjetas usan todo el ancho de la columna.
 */
export function LegalSectionView({ section }: { section: LegalSection }) {
  return (
    <section aria-labelledby={section.heading.id}>
      <LegalHeadingView heading={section.heading} />
      <div className="mt-4 space-y-4 text-base/7 text-fg">
        <LegalBlocks blocks={section.blocks} />
      </div>
    </section>
  )
}
