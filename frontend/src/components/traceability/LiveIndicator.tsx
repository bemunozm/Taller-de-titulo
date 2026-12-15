import clsx from 'clsx'
import { formatClock } from '@/helpers/visitsView'

interface LiveIndicatorProps {
  /** La última revisión falló: lo que se ve son datos guardados. */
  stale: boolean
  /** Cuándo llegaron los datos que se ven (ms desde 1970); 0 si aún no llegan. */
  updatedAt: number
}

/** "En vivo" mientras la lista se revisa bien; si no hay conexión, desde cuándo son los datos. */
export function LiveIndicator({ stale, updatedAt }: LiveIndicatorProps) {
  const since = updatedAt > 0 ? formatClock(new Date(updatedAt)) : null
  return (
    <p
      role="status"
      className={clsx('inline-flex items-center gap-1.5 text-sm font-semibold', stale ? 'text-warning' : 'text-success')}
    >
      <span aria-hidden="true" className="size-2 rounded-full bg-current" />
      {stale ? `Sin conexión${since ? ` · datos de las ${since}` : ''}` : 'En vivo'}
    </p>
  )
}
