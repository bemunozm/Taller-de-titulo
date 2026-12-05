import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { useId, type ReactNode } from 'react'
import { formatClock, type AgendaSection, type DayGroup, type StaffAgenda } from '@/helpers/visitsView'
import type { VisitCheckKind } from '@/hooks/useVisitCheck'
import type { Visit } from '@/types/index'
import { AgendaRow } from './AgendaRow'
import { SECONDARY_BUTTON } from './visitButtonStyles'

interface RowsProps {
  now: Date
  selectedId: string | null
  onSelect: (visit: Visit) => void
  compact: boolean
  isBusy: (visitId: string) => boolean
  onCheck: (kind: VisitCheckKind, visit: Visit) => void
}

interface VisitAgendaProps extends RowsProps {
  agenda: StaffAgenda<Visit>
}

/** Ancho mínimo de la fila de la agenda: por debajo, la tarjeta se desplaza en horizontal. */
const AGENDA_MIN_WIDTH = 'min-w-[880px]'

/**
 * Agenda del día: esperan respuesta, en el condominio, la línea de "ahora" y
 * los que llegan hoy. Las secciones vacías no se dibujan.
 */
export function VisitAgenda({ agenda, ...rows }: VisitAgendaProps) {
  return (
    <AgendaCard compact={rows.compact}>
      <AgendaSectionBlock title="ESPERAN RESPUESTA" section="awaiting" visits={agenda.awaiting} withActions {...rows} />
      <AgendaSectionBlock title="EN EL CONDOMINIO" section="inside" visits={agenda.inside} withActions {...rows} />
      <NowLine now={rows.now} />
      <AgendaSectionBlock title="LLEGAN HOY" section="arriving" visits={agenda.arriving} withActions {...rows} />
    </AgendaCard>
  )
}

interface VisitDayListProps extends RowsProps {
  groups: DayGroup<Visit>[]
  section: Extract<AgendaSection, 'upcoming' | 'history'>
  page: number
  pageCount: number
  onPageChange: (page: number) => void
}

/** "Próximos días" e "Historial": filas sin acción, agrupadas por fecha y paginadas. */
export function VisitDayList({ groups, section, page, pageCount, onPageChange, ...rows }: VisitDayListProps) {
  return (
    <div className="flex flex-col gap-3">
      <AgendaCard compact={rows.compact}>
        {groups.map((group) => (
          <AgendaSectionBlock
            key={group.key}
            title={group.heading.toUpperCase()}
            section={section}
            visits={group.items}
            withActions={false}
            {...rows}
          />
        ))}
      </AgendaCard>
      {pageCount > 1 ? <PageNav page={page} pageCount={pageCount} onPageChange={onPageChange} /> : null}
    </div>
  )
}

interface AgendaCardProps {
  compact: boolean
  children: ReactNode
}

function AgendaCard({ compact, children }: AgendaCardProps) {
  if (compact) {
    return <div className="flex flex-col gap-3.5">{children}</div>
  }
  return (
    <div className="overflow-x-auto rounded-[18px] border border-hairline bg-surface px-2 py-[18px] shadow-card">
      <div className={clsx('flex flex-col gap-[18px]', AGENDA_MIN_WIDTH)}>{children}</div>
    </div>
  )
}

interface AgendaSectionBlockProps extends RowsProps {
  title: string
  section: AgendaSection
  visits: Visit[]
  withActions: boolean
}

function AgendaSectionBlock({ title, section, visits, withActions, ...rows }: AgendaSectionBlockProps) {
  const headingId = useId()
  if (visits.length === 0) return null

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3 px-4">
        <h2 id={headingId} className="text-xs font-semibold tracking-[0.06em] text-fg-muted">
          {title}
        </h2>
        <small className="text-xs text-fg-muted">{visits.length}</small>
      </div>
      <ul className="flex flex-col gap-1 max-lg:gap-2.5">
        {visits.map((visit) => (
          <li key={visit.id} className={clsx(!rows.compact && 'border-t border-hairline first:border-t-0')}>
            <AgendaRow
              visit={visit}
              section={section}
              now={rows.now}
              selected={rows.selectedId === visit.id}
              onSelect={rows.onSelect}
              compact={rows.compact}
              withActions={withActions}
              busy={rows.isBusy(visit.id)}
              onCheck={rows.onCheck}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

interface NowLineProps {
  now: Date
}

/** "AHORA · 17:42": marca la hora actual entre quienes ya están adentro y los que llegan hoy. */
function NowLine({ now }: NowLineProps) {
  return (
    <div role="separator" aria-label={`Ahora, ${formatClock(now)}`} className="flex items-center gap-2.5 px-4 py-1.5 text-xs font-semibold tracking-[0.03em] text-accent">
      <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
      <span>AHORA · {formatClock(now)}</span>
      <span aria-hidden="true" className="h-0.5 flex-1 rounded-full bg-accent opacity-45" />
    </div>
  )
}

interface PageNavProps {
  page: number
  pageCount: number
  onPageChange: (page: number) => void
}

function PageNav({ page, pageCount, onPageChange }: PageNavProps) {
  return (
    <nav aria-label="Páginas" className="flex items-center justify-between gap-3">
      <button type="button" className={SECONDARY_BUTTON} disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
        <ChevronLeftIcon aria-hidden="true" className="size-4" />
        Anterior
      </button>
      <span className="text-sm text-fg-muted">
        Página {page} de {pageCount}
      </span>
      <button type="button" className={SECONDARY_BUTTON} disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
        Siguiente
        <ChevronRightIcon aria-hidden="true" className="size-4" />
      </button>
    </nav>
  )
}

/** Siluetas de filas mientras carga. */
export function AgendaSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-2 rounded-[18px] border border-hairline bg-surface p-4 shadow-card">
      <span className="sr-only">Cargando visitas</span>
      {[0, 1, 2, 3].map((slot) => (
        <div key={slot} aria-hidden="true" className="h-[60px] animate-pulse rounded-[10px] bg-surface-2 motion-reduce:animate-none" />
      ))}
    </div>
  )
}
