import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { getMyRecentChecks, type RecentCheck } from '@/api/VisitAPI'
import { formatCheckTime } from '@/helpers/scanVerdict'
import { MY_RECENT_CHECKS_QUERY_KEY } from '@/hooks/useQrScanner'
import { TEXT_BUTTON } from '@/components/visits/visitButtonStyles'

/** Los registros se refrescan solos al registrar uno nuevo; esto cubre otros equipos de la misma cuenta. */
const RECENT_CHECKS_STALE_MS = 30_000
const SKELETON_ROWS = [0, 1, 2]

interface RecentChecksProps {
  /** Cuántos mostrar como máximo; sin tope, los que entregue el servidor (20). */
  limit?: number
  className?: string
}

/**
 * "Lo último que registraste": las entradas y salidas de la cuenta (no del
 * equipo) con su hora. Los códigos rechazados no se guardan, así que no
 * aparecen aquí.
 */
export function RecentChecks({ limit, className }: RecentChecksProps) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: MY_RECENT_CHECKS_QUERY_KEY,
    queryFn: getMyRecentChecks,
    staleTime: RECENT_CHECKS_STALE_MS,
  })
  const items = limit === undefined ? data : data?.slice(0, limit)

  return (
    <section aria-labelledby="scanner-recent-title" className={clsx('flex flex-col gap-1', className)}>
      <h2 id="scanner-recent-title" className="mb-1.5 text-xs font-semibold tracking-[0.06em] text-fg-muted">
        LO ÚLTIMO QUE REGISTRASTE
      </h2>

      {isLoading ? (
        <div role="status" aria-busy="true" className="flex flex-col gap-2">
          <span className="sr-only">Cargando tus últimos registros</span>
          {SKELETON_ROWS.map((row) => (
            <div key={row} aria-hidden="true" className="h-12 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
          ))}
        </div>
      ) : isError ? (
        <div role="alert" className="flex flex-col items-start gap-1 text-sm text-fg-muted">
          <p>No pudimos cargar tus últimos registros.</p>
          <button type="button" className={clsx(TEXT_BUTTON, '-ml-4')} onClick={() => void refetch()}>
            Reintentar
          </button>
        </div>
      ) : !items || items.length === 0 ? (
        <p className="text-sm text-fg-muted">Todavía no registraste ninguna entrada ni salida.</p>
      ) : (
        <ul className="flex flex-col">
          {items.map((item) => (
            <RecentCheckRow key={item.id} item={item} />
          ))}
        </ul>
      )}
    </section>
  )
}

interface RecentCheckRowProps {
  item: RecentCheck
}

function RecentCheckRow({ item }: RecentCheckRowProps) {
  const isCheckIn = item.kind === 'check-in'

  return (
    <li className="flex min-h-12 items-center gap-3 text-sm text-fg">
      <time dateTime={item.at} className="w-11 shrink-0 font-semibold tabular-nums">
        {formatCheckTime(item.at)}
      </time>
      <span className="min-w-0 flex-1 truncate font-semibold">{item.visitorName}</span>
      <span className={clsx('shrink-0 text-[13px] font-semibold', isCheckIn ? 'text-success' : 'text-accent')}>
        {isCheckIn ? 'Entró' : 'Salió'}
      </span>
    </li>
  )
}
