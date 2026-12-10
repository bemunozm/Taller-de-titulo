import { Link } from 'react-router-dom'
import { PlusIcon, UserIcon } from '@heroicons/react/24/outline'
import { ChevronRightIcon } from '@heroicons/react/16/solid'
import { TraceTag } from '@/components/traceability/TraceTag'
import { formatChileClock } from '@/helpers/chileTime'
import { describeVisitToday, visitStateChip } from '@/helpers/residentHome'
import { getInitials } from '@/helpers/visitsView'
import type { HomeSection, VisitToday } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HOME_LINK_CLASS, HOME_PRIMARY_LINK, HOME_SECONDARY_LINK } from './homeStyles'
import { HomeEmpty } from './HomeEmpty'
import { HomeSkeleton, SectionState } from './HomeStates'

function visitPath(id: string): string {
  return `/visits?visit=${encodeURIComponent(id)}`
}

function VisitRow({ visit, now, canOpen }: { visit: VisitToday; now: Date; canOpen: boolean }) {
  const chip = visitStateChip(visit.state)
  const clock = formatChileClock(visit.at)
  const shares = visit.state === 'expected'
  return (
    <li className="flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3.5 first:pt-1 last:pb-0">
      <time dateTime={visit.at} className="w-[52px] shrink-0 text-lg font-semibold text-fg tabular-nums">
        {clock}
      </time>
      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-selected text-sm font-semibold text-accent"
      >
        {getInitials(visit.visitorName) || <UserIcon className="size-5" />}
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-base leading-snug font-semibold text-fg">{visit.visitorName}</p>
        <p className="text-sm text-fg-muted">{describeVisitToday(visit, now)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2.5 max-sm:w-full max-sm:justify-between max-sm:pl-[calc(52px+0.875rem)]">
        <TraceTag label={chip.label} tone={chip.tone} />
        {canOpen ? (
          shares ? (
            <Link to={visitPath(visit.id)} className={HOME_SECONDARY_LINK} aria-label={`Compartir pase de ${visit.visitorName}`}>
              Compartir pase
            </Link>
          ) : (
            <Link to={visitPath(visit.id)} className={HOME_LINK_CLASS} aria-label={`Ver visita de ${visit.visitorName}`}>
              Ver
              <ChevronRightIcon aria-hidden="true" className="size-4" />
            </Link>
          )
        ) : null}
      </div>
    </li>
  )
}

interface VisitsTodayCardProps {
  section: HomeSection<VisitToday[]> | undefined
  loading: boolean
  onRetry: () => void
  now: Date
  /** Puede abrir `/visits` (permiso `visits.read`). */
  canOpenVisits: boolean
  canCreateVisit: boolean
}

/** "Hoy en tu casa": quién viene hoy, a qué hora, y si ya entró. */
export function VisitsTodayCard({ section, loading, onRetry, now, canOpenVisits, canCreateVisit }: VisitsTodayCardProps) {
  const link: HomeCardLink | null = canOpenVisits ? { to: '/visits', label: 'Ver todas las visitas' } : null
  return (
    <HomeCard id="visits" title="Hoy en tu casa" link={link}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={3} label="Cargando las visitas de hoy" />}
      >
        {(visits) =>
          visits.length === 0 ? (
            <HomeEmpty
              icon={UserIcon}
              title="Nadie anunciado para hoy"
              description="Cuando invites a alguien, aquí verás a qué hora llega y si ya entró."
              action={
                canCreateVisit ? (
                  <Link to="/visits?new=1" className={HOME_PRIMARY_LINK}>
                    <PlusIcon aria-hidden="true" className="size-[18px]" />
                    Invitar visita
                  </Link>
                ) : null
              }
            />
          ) : (
            <ul className="flex flex-col divide-y divide-hairline">
              {visits.map((visit) => (
                <VisitRow key={visit.id} visit={visit} now={now} canOpen={canOpenVisits} />
              ))}
            </ul>
          )
        }
      </SectionState>
    </HomeCard>
  )
}
