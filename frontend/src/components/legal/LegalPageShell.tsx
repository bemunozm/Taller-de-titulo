import type { ReactNode } from 'react'
import { ChevronRightIcon } from '@heroicons/react/20/solid'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import { Wordmark } from '@/components/shell/Wordmark'
import { LEGAL_INDEX_ROUTE } from '@/legal/legalVersions'

interface LegalPageShellProps {
  /** Pie: qué documento es y su versión. */
  footerLabel: string
  /** Hojas de impresión: cada sección en su página (carteles). */
  printSheets?: boolean
  children: ReactNode
}

/**
 * Marco de las páginas legales públicas: enlace para saltar, encabezado, contenido y pie. Sin sesión ni layout
 * autenticado; sus enlaces al inicio van a `/`, que lleva al panel con sesión y al login sin ella.
 */
export function LegalPageShell({ footerLabel, printSheets = false, children }: LegalPageShellProps) {
  return (
    <div className={clsx('legal-page min-h-dvh bg-bg text-fg', printSheets && 'legal-print-sheets')}>
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-fg focus:shadow-card focus:outline-2 focus:outline-accent print:hidden"
      >
        Saltar al contenido
      </a>

      <header className="print:hidden">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Wordmark to="/" />
          <Link
            to="/"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface pr-3 pl-4 text-sm font-semibold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2"
          >
            Ir a Vigilia
            <ChevronRightIcon aria-hidden="true" className="size-4" />
          </Link>
        </div>
      </header>

      <main id="contenido">{children}</main>

      <footer className="border-t border-border/60 print:hidden">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-8 text-sm text-fg-muted sm:flex-row sm:justify-between sm:px-8">
          <p>
            Vigilia · {footerLabel} ·{' '}
            <Link to={LEGAL_INDEX_ROUTE} className="rounded-md font-medium text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              Documentos legales
            </Link>
          </p>
          <a href="#contenido" className="rounded-md font-medium text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Volver arriba
          </a>
        </div>
      </footer>
    </div>
  )
}
