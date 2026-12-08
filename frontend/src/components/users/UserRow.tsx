import { ChevronRightIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import { describeOrganization, describeUserHouse, userCompactSubtitle, userRolesText, userSecondaryLine } from '@/helpers/userRow'
import { resolveUserStatus } from '@/helpers/userStatus'
import type { UserListItem } from '@/types/userAdmin'
import { UserAvatar } from './UserAvatar'
import { UserStatusTag } from './UserStatusTag'

/*
 * La fila responde al ancho de su contenedor (`@container` en la lista), no al de la pantalla: con el panel de
 * detalle abierto la lista queda angosta aunque la pantalla sea ancha. Desde 780 px son cinco columnas (persona,
 * roles, dónde vive, estado y flecha); debajo, una tarjeta compacta con una sola línea de contexto, que puede
 * ocupar dos líneas para no cortar la familia ni la unidad.
 */

export interface UserRowProps {
  user: UserListItem
  /** Enlace que abre el detalle (conserva filtros y búsqueda en la URL). */
  href: string
  selected: boolean
  /** Ya hay un detalle abierto: se reemplaza la entrada del historial en vez de apilarla. */
  replace: boolean
  isSelf: boolean
}

function UserRowView({ user, href, selected, replace, isSelf }: UserRowProps) {
  const status = resolveUserStatus(user)
  const anonymized = status === 'anonymized'
  const house = describeUserHouse(user)
  const organization = describeOrganization(user)
  const email = userSecondaryLine(user)

  return (
    <Link
      to={href}
      replace={replace}
      state={{ userOpened: true }}
      data-row-id={user.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid min-h-[68px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[14px] px-3 py-2.5',
        '@[780px]:grid-cols-[auto_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.1fr)_120px_16px] @[780px]:px-4',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        (status === 'disabled' || anonymized) && !selected && 'opacity-65',
      )}
    >
      <UserAvatar user={user} className="col-start-1 row-start-1" />

      <span className="col-start-2 row-start-1 flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <b className="truncate text-[15px] font-semibold text-fg" title={user.name}>
            {user.name}
          </b>
          {isSelf ? (
            <span className="shrink-0 rounded-full bg-selected px-2 py-px text-[11px] font-semibold text-accent">Tú</span>
          ) : null}
        </span>
        <small className="hidden truncate text-xs text-fg-muted @[780px]:block" title={email}>
          {email}
        </small>
        <small className="line-clamp-2 text-[13px] leading-snug text-fg-muted @[780px]:hidden">{userCompactSubtitle(user)}</small>
      </span>

      <span className="hidden min-w-0 flex-col @[780px]:col-start-3 @[780px]:row-start-1 @[780px]:flex">
        {anonymized ? null : (
          <>
            <span className="truncate text-sm text-fg">{userRolesText(user)}</span>
            {organization ? <small className="truncate text-xs text-fg-muted">{organization}</small> : null}
          </>
        )}
      </span>

      <span className="hidden min-w-0 flex-col @[780px]:col-start-4 @[780px]:row-start-1 @[780px]:flex">
        <span className="truncate text-sm text-fg-muted">{house.family}</span>
        {house.unit ? <small className="truncate text-xs text-fg-muted">{house.unit}</small> : null}
      </span>

      <span
        className={clsx(
          'col-start-3 row-start-1 justify-self-end @[780px]:col-start-5 @[780px]:justify-self-start',
          status === 'active' && 'hidden @[780px]:block',
        )}
      >
        <UserStatusTag status={status} />
      </span>

      <ChevronRightIcon
        aria-hidden="true"
        className="hidden size-4 text-fg-muted @[780px]:col-start-6 @[780px]:row-start-1 @[780px]:block"
      />
    </Link>
  )
}

export const UserRow = memo(UserRowView)
