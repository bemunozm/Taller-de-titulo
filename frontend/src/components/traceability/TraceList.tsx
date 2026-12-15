import { ArrowPathIcon } from '@heroicons/react/24/outline'
import type { ReactNode } from 'react'
import { describeShown, traceDayHeading } from '@/helpers/traceFormat'
import { describePending } from '@/helpers/traceFilterOptions'
import { groupVisitsByDay } from '@/helpers/visitsView'
import { SECONDARY_BUTTON } from './traceButtons'

interface TraceListProps<T> {
  /** Qué lista es, para el nombre accesible ("Pasos de vehículos"). */
  label: string
  rows: ReadonlyArray<T>
  getId: (row: T) => string
  getTime: (row: T) => string
  renderRow: (row: T) => ReactNode
  total: number
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
  pendingCount: number
  onReveal: () => void
  now: Date
}

/**
 * Lista agrupada por día con "Ver más" y "Mostrando N de TOTAL". Lo que llega
 * mientras se lee no se inserta: aparece como un aviso que se toca para verlo.
 */
export function TraceList<T>({
  label,
  rows,
  getId,
  getTime,
  renderRow,
  total,
  hasMore,
  isFetchingMore,
  onMore,
  pendingCount,
  onReveal,
  now,
}: TraceListProps<T>) {
  const groups = groupVisitsByDay(rows, getTime, now)

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <div aria-live="polite">
        {pendingCount > 0 ? (
          <button
            type="button"
            onClick={onReveal}
            className="mx-auto mt-1 mb-1 flex min-h-11 items-center gap-2 rounded-full bg-selected px-4 text-sm font-semibold text-accent transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <ArrowPathIcon aria-hidden="true" className="size-4" />
            {describePending(pendingCount)}
          </button>
        ) : null}
      </div>

      {groups.map((group) => (
        <section key={group.key} aria-label={`${label}, ${traceDayHeading(group.key, group.heading)}`}>
          <h2 className="px-4 pt-4 pb-1 text-xs font-semibold tracking-[0.06em] text-fg-muted">
            {traceDayHeading(group.key, group.heading)}
          </h2>
          <ul>
            {group.items.map((row) => (
              <li key={getId(row)} className="border-t border-hairline first:border-t-0">
                {renderRow(row)}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-2">
        <p className="text-xs text-fg-muted">{describeShown(rows.length, total)}</p>
        {hasMore ? (
          <button type="button" className={SECONDARY_BUTTON} disabled={isFetchingMore} onClick={onMore}>
            {isFetchingMore ? 'Cargando…' : 'Ver más'}
          </button>
        ) : null}
      </div>
    </div>
  )
}
