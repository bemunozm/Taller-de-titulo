import { AuditAvatar } from '@/components/audit/AuditRow'
import { buildChangeSentence, describeAuditActor } from '@/helpers/homeAudit'
import { formatSinceMoment } from '@/helpers/homeFormat'
import type { AuditLogRow } from '@/types/audit'
import type { HomeSection } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HomeSkeleton, SectionState } from './HomeStates'

interface RecentChangesCardProps {
  section: HomeSection<AuditLogRow[]>
  loading: boolean
  onRetry: () => void
  now: Date
  link: HomeCardLink | null
}

/** "Últimos cambios": las últimas filas de auditoría con la misma frase que la vista de Auditoría. */
export function RecentChangesCard({ section, loading, onRetry, now, link }: RecentChangesCardProps) {
  return (
    <HomeCard id="changes" title="Últimos cambios" link={link}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={4} label="Cargando los últimos cambios" />}
      >
        {(changes) =>
          changes.length === 0 ? (
            <p className="rounded-[14px] bg-surface-2 px-4 py-5 text-center text-sm text-fg-muted">
              Todavía no hay cambios registrados.
            </p>
          ) : (
            <ol className="flex flex-col divide-y divide-hairline">
              {changes.map((log) => {
                const sentence = buildChangeSentence(log)
                return (
                  <li key={log.id} className="flex items-center gap-3 py-3 first:pt-1 last:pb-0">
                    <time dateTime={log.createdAt} className="min-w-14 shrink-0 text-sm whitespace-nowrap text-fg-muted tabular-nums">
                      {formatSinceMoment(log.createdAt, now)}
                    </time>
                    <AuditAvatar name={log.user?.name ?? null} failed={sentence.failed} className="size-9" />
                    <div className="min-w-0 flex-1">
                      <p className="text-base leading-snug text-fg">
                        {sentence.parts.map((part, index) =>
                          part.strong ? (
                            <b key={index} className="font-semibold">
                              {part.text}
                            </b>
                          ) : (
                            <span key={index}>{part.text}</span>
                          ),
                        )}
                      </p>
                      <p className="text-sm text-fg-muted">{describeAuditActor(log)}</p>
                    </div>
                  </li>
                )
              })}
            </ol>
          )
        }
      </SectionState>
    </HomeCard>
  )
}
