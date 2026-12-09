import { CpuChipIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import { TraceTag } from '@/components/traceability/TraceTag'
import { buildAuditSentence, rowAreaLabel } from '@/helpers/auditSentence'
import { getInitials, formatClock } from '@/helpers/visitsView'
import type { AuditLogRow } from '@/types/audit'

/** Marca en `location.state` de que el detalle se abrió desde esta lista (cerrar = volver atrás). */
export interface RecordOpenedState {
  recordOpened: boolean
}

interface AuditAvatarProps {
  name: string | null
  failed?: boolean
  className?: string
}

/** Iniciales de quien lo hizo; sin actor, el icono del sistema. */
export function AuditAvatar({ name, failed = false, className }: AuditAvatarProps) {
  const initials = name ? getInitials(name) : ''
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'flex size-10 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
        failed ? 'bg-danger/13 text-danger' : name ? 'bg-selected text-accent' : 'bg-surface-2 text-fg-muted',
        className,
      )}
    >
      {initials !== '' ? initials : <CpuChipIcon className="size-5" />}
    </span>
  )
}

export interface AuditRowProps {
  log: AuditLogRow
  /** Enlace que abre el detalle (conserva filtros en la URL). */
  href: string
  selected: boolean
  /** Reemplaza la entrada del historial (hay otro detalle abierto: no se apilan). */
  replace?: boolean
  fromList?: boolean
  /** El super administrador ve de qué condominio es cada fila. */
  showOrganization?: boolean
}

function AuditRowView({ log, href, selected, replace = false, fromList = true, showOrganization = false }: AuditRowProps) {
  const sentence = buildAuditSentence(log)
  const area = rowAreaLabel(log)
  const failedLogin = log.action === 'LOGIN_FAILED'
  const state: RecordOpenedState = { recordOpened: fromList }
  const rowLabel = `${formatClock(log.createdAt)}. ${sentence.plain}${sentence.detail ? `. ${sentence.detail}` : ''}. ${area}`
  const organization = showOrganization ? (log.organization?.name ?? null) : null

  return (
    <Link
      to={href}
      replace={replace}
      state={state}
      data-row-id={log.id}
      aria-label={rowLabel}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid min-h-[72px] grid-cols-[40px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded-[14px] px-3 py-3',
        '@2xl:grid-cols-[52px_40px_minmax(0,1fr)_auto] @2xl:items-center @2xl:gap-x-4 @2xl:px-4 @2xl:py-2.5',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.995] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
      )}
    >
      <time
        dateTime={log.createdAt}
        className="col-start-3 row-start-1 text-sm leading-6 font-semibold text-fg tabular-nums @2xl:col-start-1 @2xl:text-[15px] @2xl:font-medium"
      >
        {formatClock(log.createdAt)}
      </time>
      <AuditAvatar name={log.user?.name ?? null} failed={failedLogin || sentence.failed} className="col-start-1 row-start-1 @2xl:col-start-2" />
      <span className="col-start-2 row-start-1 flex min-w-0 flex-col gap-0.5 @2xl:col-start-3">
        <span className="text-[15px] leading-snug text-fg">
          {sentence.parts.map((part, index) =>
            part.strong ? (
              <b key={index} className="font-semibold">
                {part.text}
              </b>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )}
        </span>
        {sentence.detail || sentence.failed ? (
          <small className={clsx('truncate text-xs', sentence.failed ? 'font-medium text-danger' : 'text-fg-muted')}>{sentence.detail}</small>
        ) : null}
        <small className="truncate text-xs text-fg-muted @2xl:hidden">{[area, organization].filter(Boolean).join(' · ')}</small>
      </span>
      <span className="col-start-4 row-start-1 hidden items-center gap-1.5 @2xl:flex">
        {organization ? <TraceTag label={organization} tone="accent" /> : null}
        <TraceTag label={area} tone={failedLogin || sentence.failed ? 'danger' : 'muted'} />
      </span>
    </Link>
  )
}

export const AuditRow = memo(AuditRowView)
