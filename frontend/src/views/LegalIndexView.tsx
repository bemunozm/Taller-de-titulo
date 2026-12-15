import { ChevronRightIcon } from '@heroicons/react/20/solid'
import { Link } from 'react-router-dom'
import { LegalPageShell } from '@/components/legal/LegalPageShell'
import { LEGAL_DOCUMENTS, type LegalDocumentDefinition } from '@/legal/legalDocuments'

function DocumentCard({ document }: { document: LegalDocumentDefinition }) {
  return (
    <li className="relative flex flex-col rounded-2xl bg-surface p-5 ring-1 ring-border transition-colors focus-within:ring-2 focus-within:ring-accent pointer-fine:hover:bg-surface-2/60 sm:p-6">
      <p className="font-mono text-xs font-semibold text-fg-muted tabular-nums">Versión {document.version}</p>
      <h3 className="mt-2 text-lg/7 font-semibold tracking-tight text-balance text-fg">
        {/* El enlace cubre toda la tarjeta (::after), pero el nombre accesible es solo el título. */}
        <Link to={document.route} className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-2xl">
          {document.title}
        </Link>
      </h3>
      <p className="mt-2 text-sm/6 text-pretty text-fg-muted">{document.description}</p>
      <p className="mt-4 text-sm/6 text-fg">
        <span className="font-semibold">Para: </span>
        {document.audience}
      </p>
      <span aria-hidden="true" className="mt-5 inline-flex items-center gap-1 text-sm font-semibold text-accent">
        Leer
        <ChevronRightIcon className="size-4" />
      </span>
    </li>
  )
}

function DocumentGroup({ id, title, description, documents }: { id: string; title: string; description: string; documents: readonly LegalDocumentDefinition[] }) {
  return (
    <section aria-labelledby={id} className="mt-12">
      <h2 id={id} className="text-xl/8 font-semibold tracking-tight text-fg">
        {title}
      </h2>
      <p className="mt-1 max-w-[62ch] text-sm/6 text-fg-muted">{description}</p>
      <ul role="list" className="mt-5 grid gap-4 sm:grid-cols-2">
        {documents.map((document) => (
          <DocumentCard key={document.slug} document={document} />
        ))}
      </ul>
    </section>
  )
}

/** Índice público de los documentos legales (sin sesión). */
export function LegalIndexView() {
  const publicDocuments = LEGAL_DOCUMENTS.filter((document) => document.public)
  const contractDocuments = LEGAL_DOCUMENTS.filter((document) => !document.public)

  return (
    <LegalPageShell footerLabel="Documentos legales">
      <title>Documentos legales · Vigilia</title>
      <div className="mx-auto max-w-6xl px-5 pt-8 pb-20 sm:px-8 sm:pt-12">
        <p className="text-xs font-semibold tracking-[0.14em] text-accent uppercase">Ley 21.719 · Transparencia</p>
        <h1 className="mt-3 text-3xl leading-[1.15] font-semibold tracking-[-0.025em] text-balance text-fg sm:text-4xl">Documentos legales</h1>
        <p className="mt-5 max-w-[58ch] text-lg/8 text-pretty text-fg-muted">
          Los textos que rigen el uso de Vigilia y el tratamiento de tus datos en el control de acceso del condominio.
        </p>

        <DocumentGroup
          id="documentos-para-ti"
          title="Para residentes, visitas y vecinos"
          description="Lo que aceptas al usar la aplicación y cómo se cuidan tus datos."
          documents={publicDocuments}
        />
        <DocumentGroup
          id="documentos-del-servicio"
          title="Contratos del servicio"
          description="Para la administración y el personal del condominio: contratos y compromisos que se firman o se imprimen."
          documents={contractDocuments}
        />
      </div>
    </LegalPageShell>
  )
}
