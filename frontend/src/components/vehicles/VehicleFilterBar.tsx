import { ArrowsUpDownIcon, ChevronDownIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { isVehicleSort, type VehicleFilters } from '@/helpers/vehicleFilters'
import type { VehicleGroup, VehicleSort, VehicleStats } from '@/types/index'

type GroupValue = VehicleGroup | 'all'

const SORT_LABELS: Record<VehicleSort, string> = {
  activity: 'Actividad reciente',
  plate: 'Patente, de la A a la Z',
  recent: 'Registrados hace poco',
}
const SORT_VALUES: ReadonlyArray<VehicleSort> = ['activity', 'plate', 'recent']

interface VehicleFilterBarProps {
  filters: VehicleFilters
  /** Totales por grupo; `undefined` mientras llegan (las pestañas se ven sin número). */
  stats: VehicleStats | undefined
  isDesktop: boolean
  onChange: (filters: VehicleFilters) => void
}

function groupOptions(stats: VehicleStats | undefined): SegmentedControlOption<GroupValue>[] {
  return [
    { value: 'all', label: 'Todos', count: stats?.total },
    { value: 'residents', label: 'Residentes', count: stats?.residents },
    { value: 'visits', label: 'Visitas', count: stats?.visits },
    { value: 'service', label: 'Servicio', count: stats?.service },
  ]
}

/** El orden se elige con un <select> nativo: teclado, lector de pantalla y selector del celular sin trabajo extra. */
function SortSelect({ value, onChange, compact }: { value: VehicleSort; onChange: (value: VehicleSort) => void; compact: boolean }) {
  return (
    <label
      className={clsx(
        'relative inline-flex items-center rounded-xl border border-border bg-surface text-sm font-medium text-fg',
        'transition-[border-color,box-shadow] duration-150 ease-(--ease-out) focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected motion-reduce:transition-none',
        compact ? 'size-11 justify-center' : 'h-11 gap-2 pr-9 pl-3.5',
      )}
    >
      <ArrowsUpDownIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      <select
        aria-label="Ordenar vehículos"
        value={value}
        onChange={(event) => {
          if (isVehicleSort(event.target.value)) onChange(event.target.value)
        }}
        className={clsx(
          'cursor-pointer appearance-none bg-transparent text-base outline-none lg:text-sm',
          compact ? 'absolute inset-0 size-full opacity-0' : 'pr-1',
        )}
      >
        {SORT_VALUES.map((sort) => (
          <option key={sort} value={sort}>
            {SORT_LABELS[sort]}
          </option>
        ))}
      </select>
      {compact ? null : (
        <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute right-3 size-4 text-fg-muted" />
      )}
    </label>
  )
}

/** Pestañas por grupo con sus totales, chip de inactivos y orden. En celular se compacta. */
export function VehicleFilterBar({ filters, stats, isDesktop, onChange }: VehicleFilterBarProps) {
  const group: GroupValue = filters.group ?? 'all'
  const inactiveCount = stats?.inactive ?? 0
  const showInactive = inactiveCount > 0 || filters.inactive

  const tabs = (
    <SegmentedControl
      aria-label="Qué vehículos ver"
      className="max-lg:w-full max-lg:*:min-w-0 max-lg:*:flex-1 max-lg:*:px-1 max-lg:*:text-[13px]"
      options={groupOptions(stats)}
      value={group}
      onChange={(next) => onChange({ ...filters, group: next === 'all' ? null : next })}
    />
  )

  if (isDesktop) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {tabs}
          {showInactive ? (
            <button
              type="button"
              aria-pressed={filters.inactive}
              onClick={() => onChange({ ...filters, inactive: !filters.inactive })}
              className={clsx(
                'inline-flex h-11 items-center gap-2 rounded-full border px-4 text-sm whitespace-nowrap',
                'transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                filters.inactive
                  ? 'border-accent bg-selected font-semibold text-accent'
                  : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
              )}
            >
              Inactivos
              <span className="text-xs font-semibold tabular-nums opacity-75">{inactiveCount}</span>
            </button>
          ) : null}
        </div>
        <SortSelect value={filters.sort} onChange={(sort) => onChange({ ...filters, sort })} compact={false} />
      </div>
    )
  }

  const caption = filters.inactive
    ? `${inactiveCount} ${inactiveCount === 1 ? 'inactivo' : 'inactivos'}`
    : stats
      ? `${stats[filters.group ?? 'total']} ${(stats[filters.group ?? 'total'] === 1) ? 'vehículo' : 'vehículos'}`
      : ''

  return (
    <div className="flex flex-col gap-2">
      {tabs}
      <div className="flex min-h-11 items-center justify-between gap-2 px-0.5">
        <p className="text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase">{caption}</p>
        <div className="flex items-center gap-1">
          {showInactive ? (
            <button
              type="button"
              aria-pressed={filters.inactive}
              onClick={() => onChange({ ...filters, inactive: !filters.inactive })}
              className="min-h-11 rounded-lg px-2 text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {filters.inactive ? 'Ver todos' : `Ver ${inactiveCount} ${inactiveCount === 1 ? 'inactivo' : 'inactivos'}`}
            </button>
          ) : null}
          <SortSelect value={filters.sort} onChange={(sort) => onChange({ ...filters, sort })} compact />
        </div>
      </div>
    </div>
  )
}
