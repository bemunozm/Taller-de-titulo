import { StatusFilterBar } from '@/components/household/StatusFilterBar'
import type { SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { DEFAULT_UNIT_STATUS } from '@/helpers/unitFilters'
import type { UnitCounts, UnitStatus } from '@/types/index'

interface UnitFilterBarProps {
  status: UnitStatus
  /** Totales del servidor; `undefined` mientras llegan (los segmentos se ven sin número). */
  counts: UnitCounts | undefined
  /** `units.delete` / `families.delete`: solo quien puede eliminar y restaurar ve el chip "Eliminadas". */
  canSeeDeleted: boolean
  onChange: (status: UnitStatus) => void
}

/** Todas / Ocupadas / Disponibles con sus totales, y los chips Desactivadas y (con permiso) Eliminadas. */
export function UnitFilterBar({ status, counts, canSeeDeleted, onChange }: UnitFilterBarProps) {
  const segments: SegmentedControlOption<UnitStatus>[] = [
    { value: 'all', label: 'Todas', count: counts?.all },
    { value: 'occupied', label: 'Ocupadas', count: counts?.occupied },
    { value: 'available', label: 'Disponibles', count: counts?.available },
  ]

  return (
    <StatusFilterBar<UnitStatus>
      label="Qué unidades ver"
      segments={segments}
      chips={[
        { value: 'inactive', label: 'Desactivadas', count: counts?.inactive },
        // El servidor solo entrega `counts.deleted` (y el estado `deleted`) a quien puede eliminar y restaurar.
        ...(canSeeDeleted ? [{ value: 'deleted' as const, label: 'Eliminadas', count: counts?.deleted }] : []),
      ]}
      value={status}
      defaultValue={DEFAULT_UNIT_STATUS}
      onChange={onChange}
    />
  )
}
