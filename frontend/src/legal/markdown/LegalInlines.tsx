import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { isEmailAddress } from '@/helpers/privacyPolicy'
import { getPlaceholderLabel, isContractOnlyKey } from '../legalConfig'
import { DOCUMENT_FILE, classifyLegalHref } from './links'
import { useLegalRender } from './renderContext'
import type { LegalInline } from './types'

const LINK_CLASS =
  'rounded-sm font-medium text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

/** Aviso "Por completar: …" de un dato que la configuración todavía no trae. Visible, distinto y legible por lector de pantalla. */
function PendingChip({ placeholderKey }: { placeholderKey: string }) {
  const label = getPlaceholderLabel(placeholderKey)
  return (
    <span
      data-legal-pending={placeholderKey}
      title="Este dato todavía no está configurado"
      className="mx-0.5 inline-block rounded-md border border-dashed border-warning/60 bg-warning/10 px-1.5 py-px align-baseline text-[0.85em]/[1.5] font-medium text-warning print:border-black print:bg-transparent print:text-black"
    >
      Por completar: {label}
    </span>
  )
}

/** Dato que fija el contrato firmado: no se configura en la web pública, así que no está "por completar". */
function ContractChip({ placeholderKey }: { placeholderKey: string }) {
  return (
    <span
      data-legal-contract={placeholderKey}
      className="mx-0.5 inline-block rounded-md bg-surface-2 px-1.5 py-px align-baseline text-[0.85em]/[1.5] font-medium text-fg-muted ring-1 ring-border print:bg-transparent print:text-black"
    >
      Según el contrato firmado
    </span>
  )
}

function Placeholder({ placeholderKey }: { placeholderKey: string }) {
  const { parties, embedded } = useLegalRender()
  if (isContractOnlyKey(placeholderKey)) {
    return <ContractChip placeholderKey={placeholderKey} />
  }
  const value = Object.hasOwn(parties, placeholderKey) ? parties[placeholderKey] : undefined
  if (value === undefined) {
    return <PendingChip placeholderKey={placeholderKey} />
  }
  if (!embedded && isEmailAddress(value)) {
    return (
      <a href={`mailto:${value}`} className={`${LINK_CLASS} break-all`}>
        {value}
      </a>
    )
  }
  return <span className="font-medium">{value}</span>
}

function LegalLink({ href, children }: { href: string; children: ReactNode }) {
  const { embedded, resolveDocument } = useLegalRender()
  if (embedded) {
    return <>{children}</>
  }
  const target = classifyLegalHref(href, (fileName) => resolveDocument(fileName)?.route)
  switch (target.kind) {
    case 'document':
      return (
        <Link to={target.route} className={LINK_CLASS}>
          {children}
        </Link>
      )
    case 'anchor':
      return (
        <a href={target.href} className={LINK_CLASS}>
          {children}
        </a>
      )
    case 'external':
      return (
        <a href={target.href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          {children}
          <span className="sr-only"> (se abre en una pestaña nueva)</span>
        </a>
      )
    case 'none':
      return <>{children}</>
  }
}

/** `04-contrato-de-encargo-de-tratamiento.md` entre comillas invertidas: se pinta como el nombre del documento, enlazado. */
function CodeSpan({ value }: { value: string }) {
  const { embedded, resolveDocument } = useLegalRender()
  const reference = DOCUMENT_FILE.test(value) ? resolveDocument(value) : undefined
  if (reference) {
    return embedded ? (
      <>{reference.title}</>
    ) : (
      <Link to={reference.route} className={LINK_CLASS}>
        {reference.title}
      </Link>
    )
  }
  return <code className="rounded-sm bg-surface-2 px-1 py-px font-mono text-[0.9em] text-fg">{value}</code>
}

export function LegalInlines({ nodes }: { nodes: readonly LegalInline[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        // Los nodos son estáticos y de solo lectura (nunca se reordenan): el índice es una clave estable.
        const key = `${node.type}-${index}`
        switch (node.type) {
          case 'text':
            return node.value
          case 'strong':
            return (
              <strong key={key} className="font-semibold text-fg">
                <LegalInlines nodes={node.children} />
              </strong>
            )
          case 'em':
            return (
              <em key={key}>
                <LegalInlines nodes={node.children} />
              </em>
            )
          case 'code':
            return <CodeSpan key={key} value={node.value} />
          case 'link':
            return (
              <LegalLink key={key} href={node.href}>
                <LegalInlines nodes={node.children} />
              </LegalLink>
            )
          case 'placeholder':
            return <Placeholder key={key} placeholderKey={node.key} />
          case 'break':
            return <br key={key} />
        }
      })}
    </>
  )
}
