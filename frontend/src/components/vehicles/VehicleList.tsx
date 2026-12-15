import { describeShown } from '@/helpers/traceFormat'
import type { GateView } from '@/helpers/vehicleGate'
import type { VehicleView } from '@/types/index'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { VehicleRow } from './VehicleRow'

interface VehicleListProps {
  vehicles: ReadonlyArray<VehicleView>
  total: number
  selectedId: string | null
  /** Enlace a la fila: conserva filtros y búsqueda en la URL. */
  hrefFor: (id: string) => string
  now: Date
  gateView: GateView
  canViewAll: boolean
  viewerId: string | null
  /** Vehículos recién eliminados: su fila se desvanece mientras llega la lista nueva. */
  leavingIds?: ReadonlySet<string>
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
  /** Texto de apoyo propio (p. ej. "Estos son los 6 vehículos de visitas"); por defecto, "Mostrando n de total". */
  footnote?: string
}

/** Lista de vehículos en una sola tarjeta, con "Mostrando n de total" y "Ver más". */
export function VehicleList({
  vehicles,
  total,
  selectedId,
  hrefFor,
  now,
  gateView,
  canViewAll,
  viewerId,
  leavingIds,
  hasMore,
  isFetchingMore,
  onMore,
  footnote,
}: VehicleListProps) {
  const hasSelection = selectedId !== null

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card @[780px]:p-2">
      <ul aria-label="Vehículos">
        {vehicles.map((vehicle) => (
          <li key={vehicle.id} className="[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
            <VehicleRow
              vehicle={vehicle}
              href={hrefFor(vehicle.id)}
              selected={vehicle.id === selectedId}
              replace={hasSelection}
              now={now}
              gateView={gateView}
              canViewAll={canViewAll}
              viewerId={viewerId}
              leaving={leavingIds?.has(vehicle.id)}
            />
          </li>
        ))}
      </ul>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 px-3.5 pt-3 pb-2">
        <p className="text-xs text-fg-muted" aria-live="polite">
          {footnote ?? describeShown(vehicles.length, total)}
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
