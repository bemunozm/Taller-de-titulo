import { ArrowPathIcon, ExclamationCircleIcon, MagnifyingGlassIcon, PlusIcon, TruckIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

interface VehiclesEmptyProps {
  /** Quien ve solo los de su casa: el texto cambia y no se habla de "residentes". */
  isResident: boolean
  canCreate: boolean
  onCreate: () => void
}

/** Todavía no hay ningún vehículo registrado. */
export function VehiclesEmpty({ isResident, canCreate, onCreate }: VehiclesEmptyProps) {
  return (
    <StateBox
      icon={TruckIcon}
      title={isResident ? 'No tienes vehículos registrados' : 'Aún no hay vehículos'}
      description={
        isResident
          ? 'Registra tu patente y el portón te abrirá solo.'
          : 'Registra las patentes de los residentes para que el portón les abra solo.'
      }
      action={
        canCreate ? (
          <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onCreate}>
            <PlusIcon aria-hidden="true" className="size-[18px]" />
            Registrar vehículo
          </Button>
        ) : null
      }
    />
  )
}

interface VehiclesNoResultsProps {
  /** Texto buscado; vacío si lo que no da resultados es solo un filtro. */
  query: string
  onClear: () => void
}

/** La búsqueda o el filtro no encontraron nada: nunca una tabla vacía sin explicación. */
export function VehiclesNoResults({ query, onClear }: VehiclesNoResultsProps) {
  const text = query.trim()
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title={text ? `Ningún vehículo coincide con "${text}"` : 'No hay vehículos en esta vista'}
      description={text ? 'Revisa la patente o busca por propietario.' : 'Prueba con otro grupo.'}
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          {text ? 'Limpiar búsqueda' : 'Ver todos'}
        </button>
      }
    />
  )
}

/** Error al cargar: no se confunde con "no hay vehículos". */
export function VehiclesLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar los vehículos"
      description="Revisa tu conexión e inténtalo de nuevo."
      role="alert"
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
          <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
          Reintentar
        </button>
      }
    />
  )
}

/** Un enlace a un vehículo que no existe o que no es de la casa de quien mira. */
export function VehicleNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={TruckIcon}
      title="No encontramos ese vehículo"
      description="Puede que lo hayan eliminado o que no sea de tu casa."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todos
        </button>
      }
    />
  )
}

/** Filas con la forma de las reales. La carga es un pulso suave de opacidad, sin brillo que corre. */
export function VehiclesSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">Cargando vehículos</span>
      {[0, 1, 2, 3, 4, 5].map((slot) => (
        <div
          key={slot}
          aria-hidden="true"
          className="flex items-center gap-3 px-3 py-4 motion-safe:animate-pulse"
        >
          <span className="h-9 w-[84px] shrink-0 rounded-md bg-surface-2" />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="h-4 w-3/5 rounded bg-surface-2" />
            <span className="h-3 w-2/5 rounded bg-surface-2" />
          </span>
        </div>
      ))}
    </div>
  )
}
