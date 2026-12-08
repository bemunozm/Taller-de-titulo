import { ChevronRightIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import { PersonAvatars } from '@/components/household/PersonAvatars'
import { ConciergeTag, StateTag } from '@/components/household/RowTags'
import { describePeople, describeUnitKind, getUnitState, unitTitle } from '@/helpers/unitDisplay'
import type { UnitListItem } from '@/types/index'

/*
 * La fila responde al ancho de su contenedor (`@container` en la lista), no al de la pantalla: con el
 * panel abierto la lista queda angosta aunque la pantalla sea ancha. Desde 780 px es una sola línea de
 * cinco columnas; debajo, una tarjeta apilada. Las clases van completas para que Tailwind las encuentre.
 */

export interface UnitRowProps {
  unit: UnitListItem
  /** Enlace que abre el detalle (conserva filtros y búsqueda en la URL). */
  href: string
  selected: boolean
  /** Ya hay un detalle abierto: se reemplaza la entrada del historial en vez de apilarla. */
  replace: boolean
}

function UnitRowView({ unit, href, selected, replace }: UnitRowProps) {
  const state = getUnitState(unit)
  const family = unit.currentFamily ?? null
  const kind = describeUnitKind(unit)
  const dim = state === 'inactive' || state === 'deleted'

  return (
    <Link
      to={href}
      replace={replace}
      state={{ unitOpened: true }}
      data-row-id={unit.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-[14px] px-3 py-3',
        '@[780px]:grid-cols-[96px_minmax(0,1fr)_minmax(0,1.4fr)_136px_16px] @[780px]:gap-y-0 @[780px]:px-4 @[780px]:py-3',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        dim && !selected && 'opacity-65',
      )}
    >
      <b title={unitTitle(unit)} className="col-start-1 row-start-1 truncate text-[15px] font-semibold text-fg">
        {unitTitle(unit)}
      </b>

      <small
        title={kind}
        className="col-span-2 row-start-2 min-w-0 truncate text-[13px] text-fg-muted @[780px]:col-span-1 @[780px]:col-start-2 @[780px]:row-start-1 @[780px]:text-sm"
      >
        {kind}
      </small>

      <span className="col-span-2 row-start-3 flex min-w-0 items-center gap-2.5 @[780px]:col-span-1 @[780px]:col-start-3 @[780px]:row-start-1">
        {family && state !== 'deleted' ? (
          <>
            <PersonAvatars people={family.memberPreview} total={family.memberCount} />
            <span className="flex min-w-0 flex-col">
              <b title={family.name} className="truncate text-sm font-semibold text-fg">
                {family.name}
              </b>
              <small className="text-xs text-fg-muted">{describePeople(family.memberCount)}</small>
            </span>
          </>
        ) : (
          <span className="truncate text-sm text-fg-muted">{state === 'available' ? 'Disponible' : 'Sin familia'}</span>
        )}
      </span>

      <span className="col-start-2 row-start-1 justify-self-end @[780px]:col-start-4 @[780px]:justify-self-end">
        {state === 'inactive' || state === 'deleted' ? (
          <StateTag kind={state} />
        ) : family?.digitalConciergeEnabled ? (
          <ConciergeTag />
        ) : null}
      </span>

      <ChevronRightIcon
        aria-hidden="true"
        className="hidden size-4 text-fg-muted @[780px]:col-start-5 @[780px]:row-start-1 @[780px]:block"
      />
    </Link>
  )
}

export const UnitRow = memo(UnitRowView)
