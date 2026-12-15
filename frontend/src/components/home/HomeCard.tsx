import type { ReactNode } from 'react'
import clsx from 'clsx'
import { ChevronRightIcon } from '@heroicons/react/16/solid'
import { Link } from 'react-router-dom'
import { HOME_CARD_CLASS, HOME_LINK_CLASS } from './homeStyles'

export interface HomeCardLink {
  to: string
  label: string
}

interface HomeCardProps {
  /** Id corto: da el id del encabezado que nombra la región. */
  id: string
  title: string
  /** Enlace a la pantalla dueña del dato; `null` si la persona no puede abrirla. */
  link?: HomeCardLink | null
  className?: string
  /** Resalta la tarjeta un momento (se llegó a ella desde un enlace). */
  highlighted?: boolean
  children: ReactNode
}

/** Tarjeta de Inicio: región con nombre, título pequeño en mayúsculas y un enlace a su pantalla. */
export function HomeCard({ id, title, link, className, highlighted = false, children }: HomeCardProps) {
  const headingId = `home-${id}`
  return (
    <section
      id={`home-card-${id}`}
      tabIndex={-1}
      aria-labelledby={headingId}
      className={clsx(
        HOME_CARD_CLASS,
        'flex scroll-mt-24 flex-col gap-3 transition-shadow duration-300 focus:outline-none motion-reduce:transition-none',
        highlighted && 'ring-2 ring-accent',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={headingId} tabIndex={-1} className="scroll-mt-24 text-xs focus:outline-none font-semibold tracking-[0.08em] text-fg-muted uppercase">
          {title}
        </h2>
        {link ? (
          <Link to={link.to} className={clsx(HOME_LINK_CLASS, '-my-2.5')}>
            {link.label}
            <ChevronRightIcon aria-hidden="true" className="size-4" />
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  )
}
