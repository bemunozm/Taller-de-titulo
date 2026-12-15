import { CheckCircleIcon, ExclamationTriangleIcon, GlobeAltIcon, ChevronRightIcon, XCircleIcon } from '@heroicons/react/24/outline'
import { Link } from 'react-router-dom'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { TraceTag } from '@/components/traceability/TraceTag'
import { DetailShell } from '@/components/traceability/DetailShell'
import { TechnicalData } from '@/components/traceability/TechnicalData'
import { entityNoun, formatFullMoment } from '@/helpers/auditFormat'
import { buildAuditDiff } from '@/helpers/auditDiff'
import { buildAuditHappened } from '@/helpers/auditFacts'
import { buildAuditSentence } from '@/helpers/auditSentence'
import { getAuditTechnicalData, isMaskedIp } from '@/helpers/auditTechnical'
import { parseUserAgent } from '@/helpers/userAgent'
import { visibleUserEmail } from '@/helpers/userDisplay'
import type { AuditLogRow } from '@/types/audit'
import { AuditChanges } from './AuditChanges'
import { AuditAvatar } from './AuditRow'

interface AuditDetailProps {
  log: AuditLogRow
  onClose: () => void
  /** Enlace a "todo lo que pasó con esta cosa"; `null` si no se puede filtrar por ella. */
  entityHref: string | null
  showOrganization: boolean
}

const SECTION_TITLE = 'text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase'

const HEADLINE_ICON = {
  success: { Icon: CheckCircleIcon, className: 'bg-success/14 text-success' },
  warning: { Icon: ExclamationTriangleIcon, className: 'bg-warning/16 text-warning' },
  danger: { Icon: XCircleIcon, className: 'bg-danger/13 text-danger' },
  neutral: { Icon: CheckCircleIcon, className: 'bg-surface-2 text-fg-muted' },
} as const

/**
 * Detalle de un registro de auditoría: la frase, quién, qué cambió (o qué pasó), desde dónde y
 * los datos técnicos plegados. En PC es un panel junto a la lista; en celular, una página.
 */
export function AuditDetail({ log, onClose, entityHref, showOrganization }: AuditDetailProps) {
  const isDesktop = useIsDesktop()
  const sentence = buildAuditSentence(log)
  const happened = sentence.failed ? null : buildAuditHappened(log)
  const diff = sentence.failed || happened ? null : buildAuditDiff({ action: log.action, entityType: log.entityType, oldValue: log.oldValue, newValue: log.newValue, description: log.description })
  const origin = parseUserAgent(log.metadata?.userAgent)
  // La IP llega ya enmascarada del servidor si no eres super administrador: se muestra tal cual.
  const ip = log.metadata?.ip ?? null
  const email = visibleUserEmail(log.user?.email)
  const actorName = log.user?.name || (log.action === 'LOGIN_FAILED' ? 'Alguien sin sesión iniciada' : 'Sistema')
  const moment = formatFullMoment(log.createdAt)
  const organization = showOrganization ? (log.organization?.name ?? null) : null

  const lead = (
    <div className="flex flex-col gap-1.5">
      <h2 className="text-xl leading-snug font-semibold tracking-[-0.01em] text-fg">{sentence.plain}</h2>
      {moment ? <p className="text-sm text-fg-muted">{moment}</p> : null}
      {sentence.failed ? (
        <p role="status" className="mt-1 inline-flex items-center gap-2 self-start rounded-lg bg-danger/10 px-3 py-1.5 text-sm font-medium text-danger">
          <XCircleIcon aria-hidden="true" className="size-4" />
          No se completó. No se aplicó ningún cambio.
        </p>
      ) : null}
    </div>
  )

  const entityLink = entityHref ? (
    <Link
      to={entityHref}
      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-brand px-4 text-sm font-semibold text-brand-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-brand-hover lg:bg-transparent lg:px-0 lg:text-accent lg:pointer-fine:hover:bg-transparent lg:pointer-fine:hover:underline"
    >
      Ver todo lo que pasó con {entityNoun(log.entityType)}
      <ChevronRightIcon aria-hidden="true" className="size-4" />
    </Link>
  ) : null

  return (
    <DetailShell label="Detalle del registro" onClose={onClose} lead={lead} actions={isDesktop ? undefined : (entityLink ?? undefined)} plainClose>
      <section aria-label="Quién" className="flex flex-col gap-3 border-t border-hairline pt-4">
        <h3 className={SECTION_TITLE}>Quién</h3>
        <div className="flex items-center gap-3">
          <AuditAvatar name={log.user?.name ?? null} className="size-11" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[15px] font-semibold text-fg">{actorName}</span>
            {email ? <span className="truncate text-xs text-fg-muted">{email}</span> : null}
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
            {log.actorRoles.slice(0, 2).map((role) => (
              <TraceTag key={role} label={role} tone="muted" />
            ))}
          </div>
        </div>
        {organization ? (
          <p className="text-sm text-fg-muted">
            Condominio: <span className="font-medium text-fg">{organization}</span>
          </p>
        ) : null}
      </section>

      {happened ? (
        <section aria-label="Qué pasó" className="flex flex-col gap-3 border-t border-hairline pt-4">
          <h3 className={SECTION_TITLE}>Qué pasó</h3>
          <div className="flex items-start gap-3">
            {(() => {
              const { Icon, className } = HEADLINE_ICON[happened.tone]
              return (
                <span aria-hidden="true" className={`flex size-10 shrink-0 items-center justify-center rounded-full ${className}`}>
                  <Icon className="size-5" />
                </span>
              )
            })()}
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="text-[15px] font-semibold text-fg">{happened.headline}</p>
              {happened.note ? <p className="text-sm text-fg-muted">{happened.note}</p> : null}
            </div>
          </div>
          {happened.facts.length > 0 ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-1 text-sm">
              {happened.facts.map((fact) => (
                <div key={fact.label} className="flex min-w-0 flex-col gap-0.5">
                  <dt className="text-xs text-fg-muted">{fact.label}</dt>
                  <dd className="font-medium break-words text-fg">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </section>
      ) : null}

      {diff ? <AuditChanges diff={diff} /> : null}

      <section aria-label="Desde dónde" className="flex flex-col gap-3 border-t border-hairline pt-4">
        <h3 className={SECTION_TITLE}>Desde dónde</h3>
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-muted">
            <GlobeAltIcon className="size-5" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-[15px] font-semibold text-fg">{origin.label ?? 'Dispositivo no reconocido'}</span>
            {ip ? <span className="text-xs text-fg-muted">{isMaskedIp(ip) ? 'IP parcial' : 'IP'} {ip}</span> : null}
          </div>
        </div>
      </section>

      {isDesktop && entityLink ? <div className="flex justify-center">{entityLink}</div> : null}

      <TechnicalData model={getAuditTechnicalData(log)} />
    </DetailShell>
  )
}
