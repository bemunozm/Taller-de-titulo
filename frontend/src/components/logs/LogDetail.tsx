import { Link } from 'react-router-dom'
import { TraceTag } from '@/components/traceability/TraceTag'
import { DetailShell } from '@/components/traceability/DetailShell'
import { TechnicalData } from '@/components/traceability/TechnicalData'
import { RecordNotFound, RecordsLoadError } from '@/components/records/RecordsStates'
import { formatFullMoment } from '@/helpers/auditFormat'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { getSystemLogTechnicalData } from '@/helpers/auditTechnical'
import { formatDuration, levelMeta, serviceLabel, typeLabel } from '@/helpers/logLabels'
import { formatClockSeconds } from '@/helpers/traceFormat'
import { useSameOperation, useSystemLogDetail } from '@/hooks/useSystemLogs'
import type { SystemLogRow } from '@/types/logs'
import { LevelMark } from './LogRow'

const SECTION_TITLE = 'text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase'

interface LogDetailPaneProps {
  id: string
  /** La fila ya cargada en la lista: se muestra al instante mientras llega el registro completo. */
  initial: SystemLogRow | undefined
  onClose: () => void
  /** Enlace a otro registro de la misma operación. */
  hrefFor: (id: string) => string
}

function SameOperation({ correlationId, currentId, hrefFor }: { correlationId: string; currentId: string; hrefFor: (id: string) => string }) {
  const same = useSameOperation(correlationId)
  const rows = same.data ?? []
  return (
    <section aria-label="Misma operación" className="flex flex-col gap-2 border-t border-hairline pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className={SECTION_TITLE}>Misma operación</h3>
        {same.data ? (
          <span className="text-xs text-fg-muted">
            {rows.length} {rows.length === 1 ? 'registro' : 'registros'}
          </span>
        ) : null}
      </div>
      {same.isLoading ? <p className="text-sm text-fg-muted">Buscando…</p> : null}
      {same.isError ? <p className="text-sm text-fg-muted">No se pudieron cargar los otros registros.</p> : null}
      {rows.length > 0 ? (
        <ul>
          {rows.map((row) => (
            <li key={row.id} className="border-t border-hairline first:border-t-0">
              <Link
                to={hrefFor(row.id)}
                replace
                aria-current={row.id === currentId ? 'true' : undefined}
                className="flex min-h-11 items-center gap-3 rounded-lg px-1 text-sm focus-visible:outline-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2/60"
              >
                <time dateTime={row.createdAt} className="text-fg-muted tabular-nums">
                  {formatClockSeconds(row.createdAt)}
                </time>
                <LevelMark level={row.level} />
                <span className="min-w-0 flex-1 truncate text-fg">{row.message}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/** El detalle de un registro técnico: mensaje, error, misma operación y datos técnicos. */
export function LogDetailPane({ id, initial, onClose, hrefFor }: LogDetailPaneProps) {
  const detail = useSystemLogDetail(id)
  const row = detail.data ?? initial

  if (!row) {
    if (detail.isLoading) {
      return (
        <div role="status" aria-busy="true" className="flex min-h-[220px] items-center justify-center rounded-[22px] border border-hairline bg-surface p-6 shadow-card">
          <span className="text-sm text-fg-muted">Cargando el registro…</span>
        </div>
      )
    }
    if (detail.isError) {
      return getApiErrorStatus(detail.error) === 404 ? (
        <RecordNotFound onClose={onClose} message="Ese registro ya no existe: los registros técnicos se limpian con el tiempo." />
      ) : (
        <RecordsLoadError message={detail.error?.message} onRetry={() => void detail.refetch()} />
      )
    }
    return <RecordNotFound onClose={onClose} />
  }

  const level = levelMeta(row.level)
  const moment = formatFullMoment(row.createdAt)
  const facts = [serviceLabel(row.service), typeLabel(row.type)]
  const speed = [row.responseTime !== null ? formatDuration(row.responseTime) : null, row.statusCode !== null ? `código ${row.statusCode}` : null].filter(Boolean).join(' · ')

  const lead = (
    <div className="flex flex-col gap-2">
      <h2 className="text-xl leading-snug font-semibold tracking-[-0.01em] break-words text-fg">{row.message}</h2>
      {moment ? <p className="text-sm text-fg-muted">{moment}</p> : null}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <TraceTag label={level.label} tone={level.tone} />
        <TraceTag label={facts[0]} tone="muted" />
        <TraceTag label={facts[1]} tone="muted" />
        {speed ? <span className="text-sm text-fg-muted">{speed}</span> : null}
      </div>
    </div>
  )

  return (
    <DetailShell label="Detalle del registro técnico" onClose={onClose} lead={lead} plainClose>
      {row.errorMessage ? (
        <section aria-label="Error" className="flex flex-col gap-2 border-t border-hairline pt-4">
          <h3 className={SECTION_TITLE}>Error</h3>
          <pre tabIndex={0} className="max-h-48 overflow-auto rounded-xl bg-video p-3.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-white/90 focus-visible:outline-2 focus-visible:outline-accent">
            {row.errorMessage}
          </pre>
        </section>
      ) : null}
      {row.correlationId ? <SameOperation correlationId={row.correlationId} currentId={row.id} hrefFor={hrefFor} /> : null}
      {detail.data ? <TechnicalData model={getSystemLogTechnicalData(detail.data)} /> : null}
    </DetailShell>
  )
}
