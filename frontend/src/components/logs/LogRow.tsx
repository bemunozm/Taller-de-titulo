import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import type { RecordOpenedState } from '@/components/audit/AuditRow'
import { formatDuration, isErrorLevel, levelMeta, serviceLabel, statusTone } from '@/helpers/logLabels'
import { formatClockSeconds } from '@/helpers/traceFormat'
import type { SystemLogRow } from '@/types/logs'

const DOT_TONE = {
  danger: 'bg-danger',
  warning: 'bg-warning',
  success: 'bg-success',
  accent: 'bg-accent',
  muted: 'bg-fg-muted/40',
} as const

const TEXT_TONE = {
  danger: 'text-danger',
  warning: 'text-warning',
  success: 'text-success',
  accent: 'text-accent',
  muted: 'text-fg-muted',
} as const

/** Punto de color con su palabra: el nivel nunca depende solo del color. */
export function LevelMark({ level, alwaysShowText = false }: { level: string; alwaysShowText?: boolean }) {
  const meta = levelMeta(level)
  const quiet = meta.tone === 'muted'
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className={clsx('size-2 shrink-0 rounded-full', DOT_TONE[meta.tone])} />
      <span className={clsx('text-xs font-semibold', TEXT_TONE[meta.tone], quiet && !alwaysShowText && 'sr-only')}>{meta.label}</span>
    </span>
  )
}

export interface LogRowProps {
  row: SystemLogRow
  href: string
  selected: boolean
  replace?: boolean
  fromList?: boolean
}

function LogRowView({ row, href, selected, replace = false, fromList = true }: LogRowProps) {
  const state: RecordOpenedState = { recordOpened: fromList }
  const code = row.statusCode
  return (
    <Link
      to={href}
      replace={replace}
      state={state}
      data-row-id={row.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid min-h-[56px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-[12px] px-3 py-2.5',
        '@2xl:grid-cols-[84px_84px_140px_minmax(0,1fr)_72px_48px] @2xl:gap-x-3 @2xl:px-4',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.995] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
      )}
    >
      <time dateTime={row.createdAt} className="col-start-1 row-start-1 text-sm font-medium text-fg-muted tabular-nums @2xl:col-start-1">
        {formatClockSeconds(row.createdAt)}
      </time>
      <span className="col-start-3 row-start-1 justify-self-end @2xl:col-start-2 @2xl:justify-self-start">
        <LevelMark level={row.level} alwaysShowText={isErrorLevel(row.level) || row.level === 'WARN'} />
      </span>
      <span className="col-span-3 row-start-3 truncate text-xs text-fg-muted @2xl:col-span-1 @2xl:col-start-3 @2xl:row-start-1 @2xl:text-sm">
        {serviceLabel(row.service)}
        <span className="@2xl:hidden">
          {' · '}
          {formatDuration(row.responseTime)}
          {code !== null ? ` · ${code}` : ''}
        </span>
      </span>
      <span className="col-span-3 row-start-2 min-w-0 truncate text-[15px] text-fg @2xl:col-span-1 @2xl:col-start-4 @2xl:row-start-1 @2xl:text-sm">
        {row.message}
      </span>
      <span className="hidden text-right text-sm text-fg-muted tabular-nums @2xl:block">{formatDuration(row.responseTime)}</span>
      <span className={clsx('hidden text-right text-sm font-semibold tabular-nums @2xl:block', TEXT_TONE[statusTone(code)], statusTone(code) === 'muted' && 'text-fg')}>
        {code ?? '—'}
      </span>
    </Link>
  )
}

export const LogRow = memo(LogRowView)
