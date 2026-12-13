import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { isRateLimited } from '@/helpers/faceReviewView'
import { LOAD_PROBLEMS } from '@/helpers/faceReviewViewText'

interface RefreshNoticeProps {
  error: unknown
  fetching: boolean
  onRetry: () => void
}

/** Aviso discreto cuando falló una recarga pero ya hay datos: se mantienen los últimos cargados y se puede reintentar. */
export function RefreshNotice({ error, fetching, onRetry }: RefreshNoticeProps) {
  const message = isRateLimited(error) ? `${LOAD_PROBLEMS.rateLimited} Mostrando lo último cargado.` : LOAD_PROBLEMS.refreshFailed
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-warning/12 py-1 pr-1.5 pl-3.5 text-[13px] text-fg">
      <span className="py-1.5">{message}</span>
      <button type="button" className={SECONDARY_BUTTON} disabled={fetching} onClick={onRetry}>
        {LOAD_PROBLEMS.retry}
      </button>
    </div>
  )
}
