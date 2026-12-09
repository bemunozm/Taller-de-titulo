import { ArrowPathIcon } from '@heroicons/react/24/outline'
import type { ReactNode } from 'react'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { auditDayHeading } from '@/helpers/auditFormat'
import { describePending } from '@/helpers/traceFilterOptions'
import { describeShown } from '@/helpers/traceFormat'
import { groupVisitsByDay } from '@/helpers/visitsView'
import type { SystemLogRow } from '@/types/logs'

interface LogListProps {
  rows: ReadonlyArray<SystemLogRow>
  renderRow: (row: SystemLogRow) => ReactNode
  total: number
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
  pendingCount: number
  onReveal: () => void
  now: Date
}

/** Registros técnicos agrupados por día, con encabezado de columnas en PC y "Ver más". */
export function LogList({ rows, renderRow, total, hasMore, isFetchingMore, onMore, pendingCount, onReveal, now }: LogListProps) {
  const groups = groupVisitsByDay(rows, (row) => row.createdAt, now)

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <div aria-live="polite">
        {pendingCount > 0 ? (
          <button
            type="button"
            onClick={onReveal}
            className="mt-1 mb-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-selected px-4 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span>{describePending(pendingCount)}</span>
            <span className="flex items-center gap-1.5">
              <ArrowPathIcon aria-hidden="true" className="size-4" />
              Ver ahora
            </span>
          </button>
        ) : null}
      </div>

      <div aria-hidden="true" className="hidden grid-cols-[84px_84px_140px_minmax(0,1fr)_72px_48px] gap-x-3 px-4 pt-3 pb-1 text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase @2xl:grid">
        <span>Hora</span>
        <span>Nivel</span>
        <span>Servicio</span>
        <span>Mensaje</span>
        <span className="text-right">Tardó</span>
        <span className="text-right">Código</span>
      </div>

      {groups.map((group) => {
        const heading = auditDayHeading(group.key, group.heading)
        return (
          <section key={group.key} aria-label={`Registros, ${heading}`}>
            <h2 className="px-4 pt-3 pb-1 text-sm font-semibold text-fg">{heading}</h2>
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
