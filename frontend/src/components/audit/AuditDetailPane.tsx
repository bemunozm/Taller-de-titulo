import { RecordNotFound, RecordsLoadError } from '@/components/records/RecordsStates'
import { canFilterByEntity } from '@/helpers/auditFormat'
import { useAuditEntry } from '@/hooks/useAuditLogs'
import type { AuditLogRow } from '@/types/audit'
import { AuditDetail } from './AuditDetail'

interface AuditDetailPaneProps {
  id: string
  /** La fila ya cargada en la lista, si está: evita pedirla de nuevo. */
  initial: AuditLogRow | undefined
  onClose: () => void
  entityHrefFor: (log: AuditLogRow) => string
  showOrganization: boolean
}

/** El detalle de `?item=`: usa la fila de la lista o la pide al servidor (enlace directo). */
export function AuditDetailPane({ id, initial, onClose, entityHrefFor, showOrganization }: AuditDetailPaneProps) {
  const entry = useAuditEntry(id, initial)
  const log = initial ?? entry.data ?? null

  if (log === null) {
    if (entry.isLoading) {
      return (
        <div role="status" aria-busy="true" className="flex min-h-[220px] items-center justify-center rounded-[22px] border border-hairline bg-surface p-6 shadow-card">
          <span className="text-sm text-fg-muted">Cargando el registro…</span>
        </div>
      )
    }
    if (entry.isError) return <RecordsLoadError message={entry.error?.message} onRetry={() => void entry.refetch()} />
    return <RecordNotFound onClose={onClose} />
  }

  return (
    <AuditDetail
      log={log}
      onClose={onClose}
      entityHref={canFilterByEntity(log.entityType, log.entityId) ? entityHrefFor(log) : null}
      showOrganization={showOrganization}
    />
  )
}
