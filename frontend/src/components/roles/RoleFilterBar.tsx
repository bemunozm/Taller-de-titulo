import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import type { RoleCounts } from '@/helpers/roleFilters'
import type { RoleTypeFilter } from '@/types/roles'

interface RoleFilterBarProps {
  type: RoleTypeFilter
  counts: RoleCounts
  onChange: (type: RoleTypeFilter) => void
}

/** Filtro por tipo de rol. Solo el super administrador lo ve: es quien gestiona roles personalizados y eliminados. */
export function RoleFilterBar({ type, counts, onChange }: RoleFilterBarProps) {
  const options: ReadonlyArray<SegmentedControlOption<RoleTypeFilter>> = [
    { value: 'all', label: 'Todos', count: counts.all },
    { value: 'system', label: 'De sistema', count: counts.system },
    { value: 'custom', label: 'Personalizados', count: counts.custom },
    { value: 'deleted', label: 'Eliminados', ...(counts.deleted !== undefined ? { count: counts.deleted } : {}) },
  ]

  return (
    // El relleno y el margen negativo dejan sitio al anillo de foco dentro del scroll horizontal.
    <div className="-m-1 overflow-x-auto p-1 lg:overflow-visible">
      <SegmentedControl aria-label="Tipo de rol" className="shrink-0 *:shrink-0 *:whitespace-nowrap max-lg:*:px-3" options={options} value={type} onChange={onChange} />
    </div>
  )
}
