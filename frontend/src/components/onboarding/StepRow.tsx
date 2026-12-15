import clsx from 'clsx'
import type { ComponentType, ReactNode, SVGProps } from 'react'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

interface StepListProps {
  /** Nombre accesible de la lista. */
  label: string
  /** `ol` cuando el orden importa (los pasos de "cómo funciona"). */
  as?: 'ul' | 'ol'
  className?: string
  children: ReactNode
}

/** Tarjeta que agrupa filas separadas por una línea fina. */
export function StepList({ as: Tag = 'ul', label, className, children }: StepListProps) {
  return (
    <Tag
      aria-label={label}
      className={clsx('flex flex-col divide-y divide-hairline overflow-hidden rounded-2xl border border-hairline bg-surface shadow-card', className)}
    >
      {children}
    </Tag>
  )
}

interface StepRowProps {
  /** Icono en un cuadro de acento. Si se da `leading`, no se usa. */
  icon?: Icon
  /** Elemento propio a la izquierda (avatar, número, estado). */
  leading?: ReactNode
  title: ReactNode
  /** Etiquetas de estado junto al título. */
  chips?: ReactNode
  detail?: ReactNode
  /** Acción a la derecha. */
  trailing?: ReactNode
  /** Resalta la fila recién agregada. */
  highlighted?: boolean
  className?: string
  /** Contenido extra bajo el detalle. */
  children?: ReactNode
}

/** Una fila del asistente: icono o avatar, título con estados, detalle y una acción. */
export function StepRow({ icon: RowIcon, leading, title, chips, detail, trailing, highlighted = false, className, children }: StepRowProps) {
  return (
    <li className={clsx('flex items-center gap-3.5 p-4 transition-colors duration-300 motion-reduce:transition-none', highlighted && 'bg-success/10', className)}>
      {leading ??
        (RowIcon ? (
          <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
            <RowIcon className="size-5" />
          </span>
        ) : null)}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-0 text-[15px] leading-snug font-semibold text-fg">{title}</p>
          {chips}
        </div>
        {detail ? <div className="text-sm leading-snug text-fg-muted">{detail}</div> : null}
        {children}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </li>
  )
}
