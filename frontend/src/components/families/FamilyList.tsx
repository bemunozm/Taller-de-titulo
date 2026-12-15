import { ListFooter } from '@/components/household/panelParts'
import type { FamilyListItem } from '@/types/index'
import { FamilyRow } from './FamilyRow'

interface FamilyListProps {
  families: ReadonlyArray<FamilyListItem>
  total: number
  selectedId: string | null
  /** Enlace a la fila: conserva filtros y búsqueda en la URL. */
  hrefFor: (id: string) => string
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
}

/** Lista de familias en una sola tarjeta, con "Mostrando n de total" y "Ver más". */
export function FamilyList({ families, total, selectedId, hrefFor, hasMore, isFetchingMore, onMore }: FamilyListProps) {
  const hasSelection = selectedId !== null

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card @[780px]:p-2">
      <ul aria-label="Familias">
        {families.map((family) => (
          <li key={family.id} className="[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
            <FamilyRow family={family} href={hrefFor(family.id)} selected={family.id === selectedId} replace={hasSelection} />
          </li>
        ))}
      </ul>
      <ListFooter shown={families.length} total={total} hasMore={hasMore} isFetchingMore={isFetchingMore} onMore={onMore} />
    </div>
  )
}
