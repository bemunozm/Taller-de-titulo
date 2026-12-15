import { MagnifyingGlassIcon, PlusIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import {
  classifyStaffAgenda,
  countTodayVisits,
  formatLongDate,
  groupVisitsByDay,
  matchesVisitSearch,
  paginate,
  type StaffAgenda,
} from '@/helpers/visitsView'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { useVisitCheck, type VisitCheckKind } from '@/hooks/useVisitCheck'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import type { Visit } from '@/types/index'
import { AgendaSkeleton, VisitAgenda, VisitDayList } from './VisitAgenda'
import { VisitDetailPanel, VisitDetailSheet } from './VisitDetailPanel'
import { StateBox, VisitsLoadError } from './VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from './visitButtonStyles'

type Tab = 'today' | 'upcoming' | 'history'

export interface StaffVisitsProps {
  visits: ReadonlyArray<Visit>
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  onCreate: () => void
  onEdit: (visit: Visit) => void
  onCancel: (visit: Visit) => void
  onDelete: (visit: Visit) => void
  /** Visita abierta en el panel de detalle (`?visit=<id>`). */
  selectedVisit: Visit | null
  onSelect: (visit: Visit | null) => void
}

function filterAgenda(agenda: StaffAgenda<Visit>, query: string): StaffAgenda<Visit> {
  const keep = (visit: Visit) => matchesVisitSearch(visit, query)
  return {
    awaiting: agenda.awaiting.filter(keep),
    inside: agenda.inside.filter(keep),
    arriving: agenda.arriving.filter(keep),
    upcoming: agenda.upcoming.filter(keep),
    history: agenda.history.filter(keep),
  }
}

/**
 * Vista del personal: la agenda del día con el panel de detalle al lado (en
 * celular, tarjetas apiladas y el detalle en una hoja inferior).
 */
export function StaffVisits({
  visits,
  isLoading,
  isError,
  onRetry,
  onCreate,
  onEdit,
  onCancel,
  onDelete,
  selectedVisit,
  onSelect,
}: StaffVisitsProps) {
  const now = useNow()
  const isDesktop = useIsDesktop()
  const { canCreate } = useVisitPermissions()
  const check = useVisitCheck()
  const [tab, setTab] = useState<Tab>('today')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)

  const agenda = useMemo(() => classifyStaffAgenda(visits, now), [visits, now])
  const filtered = useMemo(() => filterAgenda(agenda, query), [agenda, query])
  const hasQuery = query.trim() !== ''
  const todayCount = countTodayVisits(agenda)

  const changeTab = (next: Tab) => {
    setTab(next)
    setPage(1)
  }
  const changeQuery = (next: string) => {
    setQuery(next)
    setPage(1)
  }

  // Identidades estables: las filas van en `React.memo` y no deben repintarse por cada render de la vista.
  const { run: runCheck, isBusy } = check
  const handleCheck = useCallback((kind: VisitCheckKind, visit: Visit) => void runCheck(kind, visit), [runCheck])
  const rows = {
    now,
    selectedId: selectedVisit?.id ?? null,
    onSelect,
    compact: !isDesktop,
    isBusy,
    onCheck: handleCheck,
  }

  const empty = (title: string, description: string, showCreate: boolean): ReactNode =>
    hasQuery ? (
      <StateBox
        icon={MagnifyingGlassIcon}
        title={`Ninguna visita coincide con "${query.trim()}"`}
        description="Revisa el nombre, el RUT o la patente."
        action={
          <button type="button" className={SECONDARY_BUTTON} onClick={() => changeQuery('')}>
            Limpiar búsqueda
          </button>
        }
      />
    ) : (
      <StateBox
        icon={MagnifyingGlassIcon}
        title={title}
        description={description}
        action={
          showCreate ? (
            <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onCreate}>
              Nueva visita
            </Button>
          ) : null
        }
      />
    )

  let content: ReactNode
  if (isLoading) {
    content = <AgendaSkeleton />
  } else if (isError) {
    content = <VisitsLoadError onRetry={onRetry} />
  } else if (tab === 'today') {
    content =
      countTodayVisits(filtered) > 0 ? (
        <VisitAgenda agenda={filtered} {...rows} />
      ) : (
        empty('No hay visitas para hoy', 'Cuando llegue alguien o se agende una visita, aparecerá aquí.', canCreate)
      )
  } else {
    const isUpcoming = tab === 'upcoming'
    const source = isUpcoming ? filtered.upcoming : filtered.history
    const paged = paginate(source, page)
    content =
      source.length > 0 ? (
        <VisitDayList
          groups={groupVisitsByDay(paged.items, (visit) => (isUpcoming ? visit.validFrom : visit.validUntil), now)}
          section={isUpcoming ? 'upcoming' : 'history'}
          page={paged.page}
          pageCount={paged.pageCount}
          onPageChange={setPage}
          {...rows}
        />
      ) : (
        empty(
          isUpcoming ? 'No hay visitas en los próximos días' : 'Aún no hay historial',
          isUpcoming
            ? 'Las visitas agendadas para otros días aparecerán aquí.'
            : 'Las visitas que terminen, venzan o se cancelen quedarán aquí.',
          canCreate && isUpcoming,
        )
      )
  }

  const detailActions = {
    now,
    busy: selectedVisit !== null && isBusy(selectedVisit.id),
    onClose: () => onSelect(null),
    onCheck: handleCheck,
    onEdit,
    onCancel,
    onDelete,
  }

  return (
    <div className="flex flex-col gap-5 lg:gap-[22px]">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">Visitas</h1>
          <p className="text-sm text-fg-muted">{formatLongDate(now)}</p>
        </div>
        <div className="flex w-full items-center gap-3 lg:w-auto">
          <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border bg-surface pr-1.5 pl-3.5 text-fg-muted transition-[border-color,box-shadow] duration-150 ease-(--ease-out) focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected motion-reduce:transition-none lg:w-80 lg:flex-none">
            <MagnifyingGlassIcon aria-hidden="true" className="size-[18px] shrink-0" />
            <input
              type="search"
              aria-label="Buscar visita"
              placeholder="Buscar por nombre, RUT o patente"
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted lg:text-sm [&::-webkit-search-cancel-button]:hidden"
            />
            {hasQuery ? (
              <button
                type="button"
                aria-label="Borrar texto de búsqueda"
                onClick={() => changeQuery('')}
                className="flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted focus-visible:outline-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2"
              >
                <XMarkIcon aria-hidden="true" className="size-4" />
              </button>
            ) : null}
          </label>
          {canCreate ? (
            <Button color="brand" aria-label="Nueva visita" className={BRAND_BUTTON_FIT} onClick={onCreate}>
              <PlusIcon aria-hidden="true" className="size-[18px]" />
              <span aria-hidden="true" className="lg:hidden">
                Nueva
              </span>
              <span aria-hidden="true" className="max-lg:hidden">
                Nueva visita
              </span>
            </Button>
          ) : null}
        </div>
      </header>

      <SegmentedControl
        aria-label="Qué visitas ver"
        className="self-start max-lg:w-full max-lg:*:flex-1"
        options={[
          { value: 'today', label: isLoading ? 'Hoy' : `Hoy (${todayCount})` },
          { value: 'upcoming', label: 'Próximos días', compactLabel: 'Próximos' },
          { value: 'history', label: 'Historial' },
        ]}
        value={tab}
        onChange={changeTab}
      />

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">{content}</div>
        {isDesktop ? (
          <aside aria-label="Detalle de la visita" className="w-[380px] shrink-0 lg:sticky lg:top-6">
            <VisitDetailPanel visit={selectedVisit} {...detailActions} />
          </aside>
        ) : null}
      </div>

      {!isDesktop ? <VisitDetailSheet visit={selectedVisit} {...detailActions} /> : null}
    </div>
  )
}
