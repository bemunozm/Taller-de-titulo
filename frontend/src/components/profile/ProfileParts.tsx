import clsx from 'clsx'
import type { ReactNode } from 'react'

interface SectionHeaderProps {
  title: string
  lead?: string
  /** Marca el título para llevarle el foco al abrir la sección en celular. */
  className?: string
}

/** Título de una sección de Mi perfil. El título recibe el foco por código al entrar a una subpantalla. */
export function SectionHeader({ title, lead, className }: SectionHeaderProps) {
  return (
    <header className={clsx('flex flex-col gap-1', className)}>
      <h2 data-profile-heading="" tabIndex={-1} className="text-2xl font-semibold text-fg outline-none">
        {title}
      </h2>
      {lead ? <p className="text-[15px] text-fg-muted">{lead}</p> : null}
    </header>
  )
}

interface BlockProps {
  /** Título del bloque (`h3`). */
  title?: string
  action?: ReactNode
  children: ReactNode
  className?: string
  id?: string
}

/** Bloque de una sección: una franja separada por una línea fina, sin tarjeta propia. */
export function Block({ title, action, children, className, id }: BlockProps) {
  return (
    <section aria-labelledby={title ? `${id ?? title}-heading` : undefined} className={clsx('border-t border-hairline py-6', className)}>
      {title || action ? (
        <div className="mb-2 flex min-h-11 items-center justify-between gap-3">
          {title ? (
            <h3 id={`${id ?? title}-heading`} className="text-base font-semibold text-fg">
              {title}
            </h3>
          ) : (
            <span />
          )}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  )
}

/** Lista de datos en lectura: etiqueta a la izquierda y valor a la derecha (apilados en celular). */
export function DataList({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={clsx('divide-y divide-hairline', className)}>{children}</dl>
}

interface DataRowProps {
  label: string
  children: ReactNode
  trailing?: ReactNode
}

export function DataRow({ label, children, trailing }: DataRowProps) {
  return (
    <div className="flex flex-col gap-0.5 py-3 sm:grid sm:grid-cols-[180px_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
      <dt className="text-sm text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-[15px] break-words text-fg">{children}</dd>
      {trailing ? <dd className="text-sm text-fg-muted">{trailing}</dd> : null}
    </div>
  )
}
