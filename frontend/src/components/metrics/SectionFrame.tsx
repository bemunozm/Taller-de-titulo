import type { ReactNode } from 'react'
import clsx from 'clsx'
import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

interface SectionFrameProps {
  /** Id corto de la sección; da el id del título que la nombra. */
  id: string
  title: string
  subtitle?: string
  /** Contenido a la derecha del título (p. ej. la leyenda). */
  aside?: ReactNode
  /** `card`: tarjeta con sombra; `flat`: filete arriba, sin caja. */
  variant?: 'card' | 'flat'
  className?: string
  children: ReactNode
}

/** Marco común de las secciones de Métricas: título, subtítulo y contenido. */
export function SectionFrame({ id, title, subtitle, aside, variant = 'flat', className, children }: SectionFrameProps) {
  const headingId = `metrics-${id}`
  return (
    <section
      aria-labelledby={headingId}
      className={clsx(
        'flex flex-col gap-4',
        variant === 'card'
          ? 'rounded-[22px] border border-hairline bg-surface p-5 shadow-card sm:p-[22px]'
          : 'border-t border-border pt-5',
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={headingId} className="text-base font-semibold text-fg">
            {title}
          </h2>
          {subtitle ? <p className="text-xs text-fg-muted">{subtitle}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  )
}

interface SectionErrorProps {
  onRetry: () => void
}

/** Una sección que falló sola: el resto de la página sigue a la vista. */
export function SectionError({ onRetry }: SectionErrorProps) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center gap-3 rounded-[18px] border border-dashed border-border p-6 text-center"
    >
      <ExclamationCircleIcon aria-hidden="true" className="size-7 text-danger" />
      <p className="text-sm font-semibold text-fg">No pudimos cargar esta parte.</p>
      <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
        Reintentar
      </button>
    </div>
  )
}

/** Sección sin datos en el período: una frase sobria, sin ceros que parezcan una falla. */
export function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className="rounded-[14px] bg-surface-2 px-4 py-6 text-center text-sm text-fg-muted">{children}</p>
}

interface SrTableProps {
  caption: string
  headers: ReadonlyArray<string>
  rows: ReadonlyArray<ReadonlyArray<string>>
}

/** Los mismos datos del gráfico como tabla, solo para lectores de pantalla. */
export function SrTable({ caption, headers, rows }: SrTableProps) {
  return (
    // El contenedor es el que se oculta: una tabla con sr-only mantiene su ancho y desborda la página.
    <div className="sr-only">
    <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          {headers.map((header) => (
            <th key={header} scope="col">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row[0]}>
            {row.map((cell, column) => (
              // Una celda por columna: el orden es fijo, no se reordena.
              <td key={headers[column]}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  )
}
