import type { RoleView } from '@/types/roles'
import { RoleRow } from './RoleRow'

interface RoleListProps {
  roles: ReadonlyArray<RoleView>
  total: number
  selectedId: string | null
  /** Enlace a la fila: conserva filtros y búsqueda en la URL. */
  hrefFor: (id: string) => string
}

/**
 * Lista de roles. PC: una sola tarjeta con filas enlazables. Celular: una tarjeta por rol. Son pocas filas y el
 * servidor no pagina, así que no hay "Ver más".
 */
export function RoleList({ roles, total, selectedId, hrefFor }: RoleListProps) {
  const hasSelection = selectedId !== null

  return (
    <div className="@container">
      <ul
        aria-label="Roles"
        className="flex flex-col gap-3 lg:gap-0 lg:rounded-[22px] lg:border lg:border-hairline lg:bg-surface lg:p-1.5 lg:shadow-card @[780px]:lg:p-2"
      >
        {roles.map((role) => (
          <li
            key={role.id}
            className="max-lg:rounded-[18px] max-lg:border max-lg:border-hairline max-lg:bg-surface max-lg:shadow-card lg:[&:not(:last-child)]:border-b lg:[&:not(:last-child)]:border-hairline"
          >
            <RoleRow role={role} total={total} href={hrefFor(role.id)} selected={role.id === selectedId} replace={hasSelection} />
          </li>
        ))}
      </ul>
    </div>
  )
}
