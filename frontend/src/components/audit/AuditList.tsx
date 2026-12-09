import { ArrowPathIcon } from '@heroicons/react/24/outline'
import type { ReactNode } from 'react'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { auditDayHeading, countActions } from '@/helpers/auditFormat'
import { describePending } from '@/helpers/traceFilterOptions'
import { describeShown } from '@/helpers/traceFormat'
import { groupVisitsByDay } from '@/helpers/visitsView'
import type { AuditLogRow } from '@/types/audit'

interface AuditListProps {
  rows: ReadonlyArray<AuditLogRow>
  renderRow: (row: AuditLogRow) => ReactNode
  total: number
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
  pendingCount: number
  onReveal: () => void
  now: Date
}

/**
 * Bitácora agrupada por día con "Ver más". Lo que llega mientras se lee no se
 * inserta: aparece como un aviso arriba que se toca para verlo.
 */
export function AuditList({ rows, renderRow, total, hasMore, isFetchingMore, onMore, pendingCount, onReveal, now }: AuditListProps) {
  const groups = groupVisitsByDay(rows, (row) => row.createdAt, now)

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <div aria-live="polite">
        {pendingCount > 0 ? (
          <button
            type="button"
            onClick={onReveal}
            className="mx-auto mt-1 mb-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-selected px-4 text-sm font-semibold text-accent transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
              {describePending(pendingCount)}
            </span>
            <span className="flex items-center gap-1.5">
              <ArrowPathIcon aria-hidden="true" className="size-4" />
              Ver ahora
            </span>
          </button>
        ) : null}
      </div>

      {groups.map((group) => {
        const heading = auditDayHeading(group.key, group.heading)
        return (
          <section key={group.key} aria-label={`Bitácora, ${heading}`}>
            <div className="flex items-baseline justify-between gap-3 px-4 pt-4 pb-1">
              <h2 className="text-sm font-semibold text-fg">{heading}</h2>
              <span className="text-xs text-fg-muted">{countActions(group.items.length)}</span>
            </div>
            <ul>
              {group.items.map((row) => (
                <li key={row.id} className="border-t border-hairline first:border-t-0">
                  {renderRow(row)}
                </li>
              ))}
            </ul>
          </section>
        )
      })}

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
