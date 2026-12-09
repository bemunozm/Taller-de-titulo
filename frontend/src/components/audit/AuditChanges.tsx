import { ArrowRightIcon, InformationCircleIcon, LockClosedIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { AuditDiff, DiffCell, DiffRow } from '@/helpers/auditDiff'
import type { ReactNode } from 'react'

function Cell({ cell, side }: { cell: DiffCell; side: 'before' | 'after' | 'single' }) {
  return (
    <span
      className={clsx(
        'inline-flex min-h-10 min-w-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm break-words',
        side === 'before' && 'bg-danger/10 text-fg-muted',
        side === 'after' && 'bg-success/12 font-semibold text-fg',
        side === 'single' && 'text-fg',
        cell.protected && 'italic',
        cell.empty && 'text-fg-muted',
      )}
    >
      {cell.protected ? <LockClosedIcon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
      {cell.text}
    </span>
  )
}

function ChangeRow({ row }: { row: DiffRow }) {
  if (row.list) {
    const { added, removed, protectedCount } = row.list
    return (
      <li className="flex flex-col gap-1.5">
        <span className="text-xs text-fg-muted">{row.label}</span>
        <p className="text-sm font-semibold text-fg">{row.summary.replace(/ en [^]*$/, '')}</p>
        {added.length > 0 ? (
          <p className="text-sm text-fg">
            <span className="text-success">Agregó:</span> {added.join(', ')}
          </p>
        ) : null}
        {removed.length > 0 ? (
          <p className="text-sm text-fg">
            <span className="text-danger">Quitó:</span> {removed.join(', ')}
          </p>
        ) : null}
        {protectedCount > 0 ? (
          <p className="text-xs text-fg-muted italic">
            {protectedCount} {protectedCount === 1 ? 'dato protegido' : 'datos protegidos'}
          </p>
        ) : null}
      </li>
    )
  }
  return (
    <li className="flex flex-col gap-1.5">
      <span className="text-xs text-fg-muted">{row.label}</span>
      <div className="flex items-center gap-2">
        {row.before ? (
          <>
            <span className="sr-only">Antes:</span>
            <Cell cell={row.before} side="before" />
          </>
        ) : null}
        {row.before && row.after ? <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" /> : null}
        {row.after ? (
          <>
            <span className="sr-only">Después:</span>
            <Cell cell={row.after} side="after" />
          </>
        ) : null}
      </div>
    </li>
  )
}

function OneSidedRow({ row }: { row: DiffRow }) {
  const cell = row.after ?? row.before
  if (!cell) return null
  return (
    <li className="flex items-baseline justify-between gap-4 border-t border-hairline py-2.5 first:border-t-0">
      <span className="text-sm text-fg-muted">{row.label}</span>
      <span className={clsx('min-w-0 text-right text-sm break-words text-fg', cell.protected && 'inline-flex items-center gap-1.5 italic')}>
        {cell.protected ? <LockClosedIcon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        {cell.text}
      </span>
    </li>
  )
}

const HEADINGS: Record<Exclude<AuditDiff['mode'], 'none'>, string> = {
  edit: 'Qué cambió',
  created: 'Quedó así',
  deleted: 'Lo que había',
  'no-before': 'Qué se registró',
  unchanged: 'Qué cambió',
  note: 'Qué cambió',
}

/** "Qué cambió": Antes → Después solo de los campos que cambiaron, o el estado digno cuando no hay con qué comparar. */
export function AuditChanges({ diff }: { diff: AuditDiff }) {
  if (diff.mode === 'none') return null

  const heading = HEADINGS[diff.mode]
  let body: ReactNode
  if (diff.mode === 'edit') {
    body = (
      <ul className="flex flex-col gap-4">
        {diff.rows.map((row) => (
          <ChangeRow key={row.key} row={row} />
        ))}
      </ul>
    )
  } else if (diff.mode === 'created' || diff.mode === 'deleted') {
    body = (
      <ul className="flex flex-col">
        {diff.rows.map((row) => (
          <OneSidedRow key={row.key} row={row} />
        ))}
      </ul>
    )
  } else if (diff.mode === 'no-before') {
    body = (
      <>
        <p className="flex items-center gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted">
          <InformationCircleIcon aria-hidden="true" className="size-5 shrink-0" />
          No quedó registrado el valor anterior.
        </p>
        {diff.rows.length > 0 ? (
          <ul className="flex flex-col">
            {diff.rows.map((row) => (
              <OneSidedRow key={row.key} row={row} />
            ))}
          </ul>
        ) : null}
      </>
    )
  } else if (diff.mode === 'note') {
    body = <p className="text-sm text-fg">{diff.text}</p>
  } else {
    body = <p className="text-sm text-fg-muted">No se detectaron cambios en los datos que se registran. Puede haber cambiado algo que no se guarda aquí.</p>
  }

  return (
    <section aria-label={heading} className="flex flex-col gap-3 border-t border-hairline pt-4">
      <h3 className="text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase">{heading}</h3>
      {body}
    </section>
  )
}
