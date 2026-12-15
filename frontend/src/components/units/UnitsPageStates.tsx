import { ArrowPathIcon, BuildingOffice2Icon, ExclamationCircleIcon, MagnifyingGlassIcon, Squares2X2Icon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { UnitStatus } from '@/types/index'

/** Todavía no hay ninguna unidad. */
export function UnitsEmpty({ canCreate, onCreateMany }: { canCreate: boolean; onCreateMany: () => void }) {
  return (
    <StateBox
      icon={BuildingOffice2Icon}
      title="Aún no hay unidades"
      description="Crea las casas o departamentos del condominio."
      action={
        canCreate ? (
          <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onCreateMany}>
            <Squares2X2Icon aria-hidden="true" className="size-[18px]" />
            Crear varias
          </Button>
        ) : null
      }
    />
  )
}

const EMPTY_STATUS_TITLES: Partial<Record<UnitStatus, string>> = {
  occupied: 'No hay unidades ocupadas',
  available: 'No hay unidades disponibles',
  inactive: 'No hay unidades desactivadas',
  deleted: 'No hay unidades eliminadas',
}

/** La búsqueda o el filtro no encontraron nada: nunca una lista vacía sin explicación. */
export function UnitsNoResults({ query, status, onClear }: { query: string; status: UnitStatus; onClear: () => void }) {
  const text = query.trim()
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title={text ? `Ninguna unidad coincide con "${text}"` : (EMPTY_STATUS_TITLES[status] ?? 'No hay unidades en esta vista')}
      description={text ? 'Busca por número, bloque o familia.' : 'Prueba con otro grupo.'}
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          {text ? 'Limpiar' : 'Ver todas'}
        </button>
      }
    />
  )
}

/** Error al cargar: no se confunde con "no hay unidades". */
export function UnitsLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar las unidades"
      description="Inténtalo de nuevo."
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

/** Un enlace a una unidad que no existe o que no se puede ver. */
export function UnitNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={BuildingOffice2Icon}
      title="No encontramos esa unidad"
      description="Puede que ya no exista o que no tengas acceso."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todas
        </button>
      }
    />
  )
}

/** Filas con la forma de las reales. La carga es un pulso suave de opacidad, sin brillo que corre. */
export function UnitsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">Cargando unidades</span>
      {[0, 1, 2, 3, 4, 5].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-4 px-3 py-4 motion-safe:animate-pulse">
          <span className="h-4 w-16 shrink-0 rounded bg-surface-2" />
          <span className="h-3 w-24 shrink-0 rounded bg-surface-2" />
          <span className="flex min-w-0 flex-1 items-center gap-3">
            <span className="size-[30px] shrink-0 rounded-full bg-surface-2" />
            <span className="h-4 w-2/5 rounded bg-surface-2" />
          </span>
        </div>
      ))}
    </div>
  )
}
