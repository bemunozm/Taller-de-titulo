import { StatusFilterBar } from '@/components/household/StatusFilterBar'
import type { SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { DEFAULT_FAMILY_STATUS } from '@/helpers/familyFilters'
import type { FamilyCounts, FamilyStatus } from '@/types/index'

interface FamilyFilterBarProps {
  status: FamilyStatus
  /** Totales del servidor; `undefined` mientras llegan (los segmentos se ven sin número). */
  counts: FamilyCounts | undefined
  /** `units.delete` / `families.delete`: solo quien puede eliminar y restaurar ve el chip "Eliminadas". */
  canSeeDeleted: boolean
  onChange: (status: FamilyStatus) => void
}

/** Todas / Con unidad / Sin unidad con sus totales, y los chips Desactivadas y (con permiso) Eliminadas. */
export function FamilyFilterBar({ status, counts, canSeeDeleted, onChange }: FamilyFilterBarProps) {
  const segments: SegmentedControlOption<FamilyStatus>[] = [
    { value: 'all', label: 'Todas', count: counts?.all },
    { value: 'with-unit', label: 'Con unidad', count: counts?.withUnit },
    { value: 'without-unit', label: 'Sin unidad', count: counts?.withoutUnit },
  ]

  return (
    <StatusFilterBar<FamilyStatus>
      label="Qué familias ver"
      segments={segments}
      chips={[
        { value: 'inactive', label: 'Desactivadas', count: counts?.inactive },
        // El servidor solo entrega `counts.deleted` (y el estado `deleted`) a quien puede eliminar y restaurar.
        ...(canSeeDeleted ? [{ value: 'deleted' as const, label: 'Eliminadas', count: counts?.deleted }] : []),
      ]}
      value={status}
      defaultValue={DEFAULT_FAMILY_STATUS}
      onChange={onChange}
    />
  )
}
