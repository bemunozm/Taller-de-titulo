import { lazy, Suspense } from 'react'
import type { LegalDocumentSlug } from '@/legal/legalVersions'

// Los textos legales (~140 KB de Markdown) viajan en su propio paquete: solo se descargan al abrir una página legal.
const LazyLegalDocumentView = lazy(() => import('./LegalDocumentView').then((module) => ({ default: module.LegalDocumentView })))
const LazyLegalIndexView = lazy(() => import('./LegalIndexView').then((module) => ({ default: module.LegalIndexView })))

function LegalLoading() {
  return (
    <div role="status" className="grid min-h-dvh place-items-center bg-bg text-sm text-fg-muted">
      Cargando…
    </div>
  )
}

export function LegalDocumentRoute({ slug }: { slug: LegalDocumentSlug }) {
  return (
    <Suspense fallback={<LegalLoading />}>
      <LazyLegalDocumentView slug={slug} />
    </Suspense>
  )
}

export function LegalIndexRoute() {
  return (
    <Suspense fallback={<LegalLoading />}>
      <LazyLegalIndexView />
    </Suspense>
  )
}
