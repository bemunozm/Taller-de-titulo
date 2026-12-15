import { ChevronRightIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import { describePeopleCount, roleTagKind } from '@/helpers/roleDisplay'
import type { RoleView } from '@/types/roles'
import { RoleMeter } from './RoleMeter'
import { RoleTag } from './RoleTag'

/*
 * La fila responde al ancho de su contenedor (`@container` en la lista), no al de la pantalla: con el panel
 * abierto la lista queda angosta aunque la pantalla sea ancha. Desde 780 px es una sola línea de cinco
 * columnas; debajo, una tarjeta apilada. Las clases van completas para que Tailwind las encuentre.
 */

export interface RoleRowProps {
  role: RoleView
  /** Total de cosas que existen: contra él se mide "Puede 38 de 86". */
  total: number
  /** Enlace que abre el detalle (conserva filtros y búsqueda en la URL). */
  href: string
  selected: boolean
  /** Ya hay un detalle abierto: se reemplaza la entrada del historial en vez de apilarla. */
  replace: boolean
}

function RoleRowView({ role, total, href, selected, replace }: RoleRowProps) {
  const held = role.permissions.length
  const dim = role.deletedAt !== null

  return (
    <Link
      to={href}
      replace={replace}
      state={{ roleOpened: true }}
      data-row-id={role.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-[14px] px-3.5 py-3.5 max-lg:rounded-[18px]',
        '@[780px]:grid-cols-[minmax(0,1fr)_132px_104px_156px_16px] @[780px]:gap-x-4 @[780px]:gap-y-0 @[780px]:px-4 @[780px]:py-3',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        dim && !selected && 'opacity-65',
      )}
    >
      <span className="col-start-1 row-start-1 flex min-w-0 flex-col gap-0.5 @[780px]:row-span-1">
        <b title={role.name} className="truncate text-[15px] font-semibold text-fg">
          {role.name}
        </b>
        <small className="line-clamp-2 text-[13px] leading-snug text-fg-muted @[780px]:truncate @[780px]:text-sm">
          {role.description || 'Sin descripción'}
        </small>
      </span>

      <span className="col-start-2 row-start-1 justify-self-end self-start @[780px]:col-start-2 @[780px]:self-center @[780px]:justify-self-start">
        <RoleTag kind={roleTagKind(role)} />
      </span>

      <span className="col-start-1 row-start-2 text-sm text-fg-muted tabular-nums @[780px]:col-start-3 @[780px]:row-start-1">
        {describePeopleCount(role.userCount)}
      </span>

      <span className="col-start-2 row-start-2 flex flex-col gap-1.5 justify-self-end text-right @[780px]:col-start-4 @[780px]:row-start-1 @[780px]:justify-self-stretch @[780px]:text-left">
        <span className="text-sm whitespace-nowrap text-fg-muted tabular-nums">
          Puede <b className="font-semibold text-fg">{held}</b> de {total}
        </span>
        <RoleMeter held={held} total={total} className="max-lg:hidden" />
      </span>

      <ChevronRightIcon
        aria-hidden="true"
        className="hidden size-4 text-fg-muted @[780px]:col-start-5 @[780px]:row-start-1 @[780px]:block"
      />
    </Link>
  )
}

export const RoleRow = memo(RoleRowView)
