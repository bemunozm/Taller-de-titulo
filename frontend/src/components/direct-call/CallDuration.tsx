import { formatCallDuration } from '@/helpers/directCall'
import { useNow } from '@/hooks/useNow'

interface CallDurationProps {
  /** Local clock (ms) when the call connected. */
  since: number
  /** Cap of the call: the last 30 s show what is left. */
  maxDurationMs: number
  className?: string
}

/** The last stretch of the call shows the time left instead of the time elapsed. */
const COUNTDOWN_FROM_MS = 30_000

/**
 * Duration of a connected direct call (`m:ss`). Its own component so only it re-renders every second. Not a live
 * region: a screen reader reading the clock every second would talk over the call.
 */
export function CallDuration({ since, maxDurationMs, className }: CallDurationProps) {
  const elapsed = Math.max(0, useNow(1000).getTime() - since)
  const left = maxDurationMs - elapsed
  if (left <= COUNTDOWN_FROM_MS) {
    return (
      <span className={className}>
        Quedan <span className="tabular-nums">{formatCallDuration(Math.max(0, left))}</span>
      </span>
    )
  }
  return <span className={`tabular-nums ${className ?? ''}`}>{formatCallDuration(elapsed)}</span>
}
