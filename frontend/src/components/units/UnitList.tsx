import { ListFooter } from '@/components/household/panelParts'
import type { UnitListItem } from '@/types/index'
import { UnitRow } from './UnitRow'

interface UnitListProps {
  units: ReadonlyArray<UnitListItem>
  total: number
  selectedId: string | null
  /** Enlace a la fila: conserva filtros y búsqueda en la URL. */
  hrefFor: (id: string) => string
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
  /** Texto de apoyo propio; por defecto, "Mostrando n de total". */
  footnote?: string
}

/** Lista de unidades en una sola tarjeta, con "Mostrando n de total" y "Ver más". */
export function UnitList({ units, total, selectedId, hrefFor, hasMore, isFetchingMore, onMore, footnote }: UnitListProps) {
  const hasSelection = selectedId !== null

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card @[780px]:p-2">
      <ul aria-label="Unidades">
        {units.map((unit) => (
          <li key={unit.id} className="[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
            <UnitRow unit={unit} href={hrefFor(unit.id)} selected={unit.id === selectedId} replace={hasSelection} />
          </li>
        ))}
      </ul>
      <ListFooter shown={units.length} total={total} hasMore={hasMore} isFetchingMore={isFetchingMore} onMore={onMore} footnote={footnote} />
    </div>
  )
}
