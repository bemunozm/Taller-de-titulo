import { ChevronRightIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import { PersonAvatars } from '@/components/household/PersonAvatars'
import { ConciergeTag, StateTag } from '@/components/household/RowTags'
import { familyUnitLabel } from '@/helpers/familyDisplay'
import { getFamilyState } from '@/helpers/familyFilters'
import { formatDayMonth } from '@/helpers/householdDates'
import { describePeople } from '@/helpers/unitDisplay'
import type { FamilyListItem } from '@/types/index'

/*
 * La fila responde al ancho de su contenedor (`@container` en la lista), no al de la pantalla. Desde 780 px
 * es una sola línea de cinco columnas; debajo, una tarjeta apilada: nombre y unidad arriba, personas abajo.
 */

export interface FamilyRowProps {
  family: FamilyListItem
  /** Enlace que abre el detalle (conserva filtros y búsqueda en la URL). */
  href: string
  selected: boolean
  /** Ya hay un detalle abierto: se reemplaza la entrada del historial en vez de apilarla. */
  replace: boolean
}

function FamilyRowView({ family, href, selected, replace }: FamilyRowProps) {
  const state = getFamilyState(family)
  const unit = familyUnitLabel(family.unit)
  const dim = state !== 'active'
  const memberCount = family.memberCount ?? 0
  const subtitle =
    state === 'deleted' && family.deletedAt ? `Eliminada el ${formatDayMonth(family.deletedAt)}` : family.description?.trim() || null

  return (
    <Link
      to={href}
      replace={replace}
      state={{ familyOpened: true }}
      data-row-id={family.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-[14px] px-3 py-3',
        '@[780px]:grid-cols-[minmax(0,1.3fr)_104px_minmax(0,1.2fr)_136px_16px] @[780px]:gap-y-0 @[780px]:px-4',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        dim && !selected && 'opacity-65',
      )}
    >
      <span className="col-start-1 row-start-1 flex min-w-0 flex-col @[780px]:row-span-1">
        <b title={family.name} className="truncate text-[15px] font-semibold text-fg">
          {family.name}
        </b>
        {subtitle ? (
          <small title={subtitle} className="truncate text-xs text-fg-muted">
            {subtitle}
          </small>
        ) : null}
      </span>

      <span
        className={clsx(
          'col-start-2 row-start-1 justify-self-end truncate text-sm font-semibold @[780px]:col-start-2 @[780px]:justify-self-start',
          unit ? 'text-fg' : state === 'active' ? 'text-warning' : 'font-normal text-fg-muted',
        )}
      >
        {unit ?? 'Sin unidad'}
      </span>

      <span className="col-span-2 row-start-2 flex min-w-0 items-center gap-2.5 @[780px]:col-span-1 @[780px]:col-start-3 @[780px]:row-start-1">
        {memberCount > 0 ? (
          <>
            <PersonAvatars people={family.memberPreview ?? []} total={memberCount} />
            <small className="text-[13px] whitespace-nowrap text-fg-muted">{describePeople(memberCount)}</small>
          </>
        ) : (
          <span className="text-sm text-fg-muted">Sin miembros</span>
        )}
      </span>

      <span className="col-start-2 row-start-2 justify-self-end @[780px]:col-start-4 @[780px]:row-start-1">
        {state === 'inactive' || state === 'deleted' ? (
          <StateTag kind={state} />
        ) : family.digitalConciergeEnabled ? (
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

export const FamilyRow = memo(FamilyRowView)
