import { Link } from 'react-router-dom'
import clsx from 'clsx'

interface WordmarkProps {
  /** Destino del logo: el inicio de la persona. */
  to: string
  className?: string
}

/** Logo tipográfico "VigilIA+". Pinta con tokens, así sirve en claro y oscuro. */
export function Wordmark({ to, className }: WordmarkProps) {
  return (
    <Link
      to={to}
      aria-label="VigilIA+, ir al inicio"
      className={clsx(
        'inline-flex items-center rounded-lg px-1 text-lg font-bold tracking-tight text-fg',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        className,
      )}
    >
      Vigil<span className="text-brand-light">IA+</span>
    </Link>
  )
}
