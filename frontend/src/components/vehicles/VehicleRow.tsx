import { ArrowLeftIcon, ArrowRightIcon } from '@heroicons/react/16/solid'
import { ChevronRightIcon, UserIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo } from 'react'
import { Link } from 'react-router-dom'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { formatPassageMoment, formatRegisteredOn, getPassageDirectionLabel } from '@/helpers/vehicleActivity'
import { getVehicleTypeLabel } from '@/helpers/vehicleAccess'
import { getGateLabel, type GateView } from '@/helpers/vehicleGate'
import { describeVehicleOwner } from '@/helpers/vehicleOwner'
import { getInitials } from '@/helpers/visitsView'
import type { VehicleView } from '@/types/index'
import { GateTag } from './GateTag'

/*
 * La fila responde al ancho de su contenedor (`@container` en la lista), no al de la pantalla: con el
 * panel de detalle abierto la lista queda angosta aunque la pantalla sea ancha. Desde 780 px es una sola
 * línea de seis columnas; debajo, una tarjeta apilada (patente a la izquierda, tres líneas a la derecha).
 * Las clases van completas (`@[780px]:...`) para que Tailwind las encuentre.
 */

export interface VehicleRowProps {
  vehicle: VehicleView
  /** Enlace que abre el detalle (conserva filtros y búsqueda en la URL). */
  href: string
  selected: boolean
  /** Ya hay un detalle abierto: se reemplaza la entrada del historial en vez de apilarla. */
  replace: boolean
  now: Date
  /** Pestaña Visitas: la etiqueta dice si la visita rige hoy. */
  gateView: GateView
  canViewAll: boolean
  viewerId: string | null
  /** Se acaba de eliminar: la fila se desvanece (solo opacidad) antes de que la lista la saque. */
  leaving?: boolean
}

/** "Marca Modelo" o "Sin descripción". */
function describeCar(vehicle: VehicleView): { title: string; known: boolean } {
  const title = [vehicle.brand, vehicle.model].filter(Boolean).join(' ').trim()
  return title ? { title, known: true } : { title: 'Sin descripción', known: false }
}

/** "Blanco · 2021 · Auto". */
function describeCarDetails(vehicle: VehicleView): string {
  return [vehicle.color, vehicle.year ? String(vehicle.year) : null, getVehicleTypeLabel(vehicle.vehicleType)]
    .filter(Boolean)
    .join(' · ')
}

function OwnerAvatar({ name, hasOwner }: { name: string; hasOwner: boolean }) {
  const initials = hasOwner ? getInitials(name) : ''
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'hidden size-[34px] shrink-0 items-center justify-center rounded-full text-xs font-semibold @[780px]:flex',
        initials ? 'bg-selected text-accent' : 'bg-surface-2 text-fg-muted',
      )}
    >
      {initials || <UserIcon className="size-4" />}
    </span>
  )
}

function VehicleRowView({ vehicle, href, selected, replace, now, gateView, canViewAll, viewerId, leaving = false }: VehicleRowProps) {
  const car = describeCar(vehicle)
  const details = describeCarDetails(vehicle)
  const owner = describeVehicleOwner(vehicle, { canViewAll, viewerId })
  const gate = getGateLabel({ ...vehicle, hasOwner: owner.hasOwner }, gateView)
  const last = vehicle.lastPassage
  const DirectionIcon = last?.direction === 'entry' ? ArrowRightIcon : last?.direction === 'exit' ? ArrowLeftIcon : null

  return (
    <Link
      to={href}
      replace={replace}
      state={{ vehicleOpened: true }}
      data-row-id={vehicle.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 rounded-[14px] px-3 py-3',
        '@[780px]:grid-cols-[100px_minmax(0,1.1fr)_minmax(0,1fr)_144px_112px_16px] @[780px]:gap-y-0 @[780px]:px-4 @[780px]:py-2.5',
        'transition-[background-color,scale,opacity] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        vehicle.active === false && !selected && 'opacity-60',
        // Solo opacidad: el hueco se cierra cuando la lista se refresca, sin animar alturas.
        leaving && 'pointer-events-none opacity-0',
      )}
      aria-hidden={leaving || undefined}
      tabIndex={leaving ? -1 : undefined}
    >
      <LicensePlate
        plate={vehicle.plate}
        className="col-start-1 row-span-3 row-start-1 self-center @[780px]:row-span-1"
      />

      <span className="col-start-2 row-start-1 flex min-w-0 flex-col gap-0.5">
        <b className={clsx('truncate text-[15px] font-semibold', car.known ? 'text-fg' : 'text-fg-muted')}>{car.title}</b>
        {details ? <small className="truncate text-xs text-fg-muted">{details}</small> : null}
      </span>

      <span className="col-start-2 row-start-2 flex min-w-0 items-center gap-2.5 @[780px]:col-start-3 @[780px]:row-start-1">
        <OwnerAvatar name={owner.name} hasOwner={owner.hasOwner} />
        <span className="flex min-w-0 items-baseline gap-1.5 text-sm @[780px]:flex-col @[780px]:items-stretch @[780px]:gap-0">
          <b
            className={clsx(
              'truncate text-[13px] font-medium text-fg-muted @[780px]:text-sm @[780px]:font-semibold',
              owner.hasOwner && '@[780px]:text-fg',
            )}
          >
            {owner.name}
          </b>
          {owner.detail ? (
            <>
              <span aria-hidden="true" className="text-fg-muted @[780px]:hidden">
                ·
              </span>
              <small className="min-w-0 truncate text-xs text-fg-muted">{owner.detail}</small>
            </>
          ) : null}
        </span>
      </span>

      <span className="col-start-2 row-start-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 @[780px]:contents">
        <span className="@[780px]:col-start-4 @[780px]:row-start-1">
          <GateTag gate={gate} />
        </span>
        <span className="flex min-w-0 flex-col @[780px]:col-start-5 @[780px]:row-start-1">
          {last ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold whitespace-nowrap text-fg tabular-nums">
                {DirectionIcon ? (
                  <DirectionIcon
                    aria-hidden="true"
                    className={clsx('size-3.5 shrink-0', last.direction === 'entry' ? 'text-success' : 'text-accent')}
                  />
                ) : null}
                {formatPassageMoment(last.at, now)}
              </span>
              {/* En la tarjeta apilada la flecha ya lo dice: solo queda para lectores de pantalla. */}
              <small className="sr-only text-xs text-fg-muted @[780px]:not-sr-only @[780px]:block">
                {getPassageDirectionLabel(last.direction)}
              </small>
            </>
          ) : (
            <>
              <span className="text-[13px] font-semibold whitespace-nowrap text-fg">Sin pasos aún</span>
              <small className="hidden text-xs text-fg-muted @[780px]:block">{formatRegisteredOn(vehicle.createdAt, now)}</small>
            </>
          )}
        </span>
      </span>

      <ChevronRightIcon
        aria-hidden="true"
        className="hidden size-4 text-fg-muted @[780px]:col-start-6 @[780px]:row-start-1 @[780px]:block"
      />
    </Link>
  )
}

export const VehicleRow = memo(VehicleRowView)
