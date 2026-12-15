import clsx from 'clsx'
import { describeShown } from '@/helpers/traceFormat'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { UserListItem } from '@/types/userAdmin'
import { UserRow } from './UserRow'

interface UserListProps {
  users: ReadonlyArray<UserListItem>
  total: number
  selectedId: string | null
  /** Enlace a la fila: conserva filtros y búsqueda en la URL. */
  hrefFor: (id: string) => string
  viewerId: string | null
  /** Son las filas de la búsqueda anterior mientras llega la nueva: se atenúan y no se pueden abrir. */
  stale?: boolean
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
}

/** Lista de cuentas en una sola tarjeta, con "Mostrando n de total" y "Ver más". */
export function UserList({ users, total, selectedId, hrefFor, viewerId, stale = false, hasMore, isFetchingMore, onMore }: UserListProps) {
  const hasSelection = selectedId !== null

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card @[780px]:p-2">
      <ul
        aria-label="Usuarios"
        aria-busy={stale || undefined}
        // `inert` también frena el teclado: una fila vieja no se abre mientras llega la lista nueva.
        inert={stale || undefined}
        className={clsx('transition-opacity duration-150 motion-reduce:transition-none', stale && 'opacity-55')}
      >
        {users.map((user) => (
          <li key={user.id} className="[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
            <UserRow
              user={user}
              href={hrefFor(user.id)}
              selected={user.id === selectedId}
              replace={hasSelection}
              isSelf={user.id === viewerId}
            />
          </li>
        ))}
      </ul>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 px-3.5 pt-3 pb-2">
        <p className="text-xs text-fg-muted" aria-live="polite">
          {describeShown(users.length, total)}
        </p>
        {hasMore ? (
          <button type="button" className={SECONDARY_BUTTON} disabled={isFetchingMore} onClick={onMore}>
            {isFetchingMore ? 'Cargando…' : 'Ver más'}
          </button>
        ) : null}
      </div>
    </div>
  )
}
