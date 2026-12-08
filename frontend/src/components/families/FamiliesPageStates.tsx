import { ArrowPathIcon, ExclamationCircleIcon, MagnifyingGlassIcon, PlusIcon, UsersIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { FamilyStatus } from '@/types/index'

/** Todavía no hay ninguna familia. */
export function FamiliesEmpty({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <StateBox
      icon={UsersIcon}
      title="Aún no hay familias"
      description="Crea una familia para asignarle una unidad y sus personas."
      action={
        canCreate ? (
          <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onCreate}>
            <PlusIcon aria-hidden="true" className="size-[18px]" />
            Nueva familia
          </Button>
        ) : null
      }
    />
  )
}

const EMPTY_STATUS_TITLES: Partial<Record<FamilyStatus, string>> = {
  'with-unit': 'No hay familias con unidad',
  'without-unit': 'No hay familias sin unidad',
  inactive: 'No hay familias desactivadas',
  deleted: 'No hay familias eliminadas',
}

/** La búsqueda o el filtro no encontraron nada. */
export function FamiliesNoResults({ query, status, onClear }: { query: string; status: FamilyStatus; onClear: () => void }) {
  const text = query.trim()
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title={text ? `Ninguna familia coincide con "${text}"` : (EMPTY_STATUS_TITLES[status] ?? 'No hay familias en esta vista')}
      description={text ? 'Busca por nombre, unidad o persona.' : 'Prueba con otro grupo.'}
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          {text ? 'Limpiar' : 'Ver todas'}
        </button>
      }
    />
  )
}

/** Error al cargar: no se confunde con "no hay familias". */
export function FamiliesLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar las familias"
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

/** Un enlace a una familia que no existe o que no se puede ver. */
export function FamilyNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={UsersIcon}
      title="No encontramos esa familia"
      description="Puede que ya no exista o que no tengas acceso."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todas
        </button>
      }
    />
  )
}

export function FamiliesSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">Cargando familias</span>
      {[0, 1, 2, 3, 4, 5].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-4 px-3 py-4 motion-safe:animate-pulse">
          <span className="flex w-2/5 min-w-0 flex-col gap-2">
            <span className="h-4 w-4/5 rounded bg-surface-2" />
            <span className="h-3 w-1/3 rounded bg-surface-2" />
          </span>
          <span className="h-4 w-16 shrink-0 rounded bg-surface-2" />
          <span className="flex min-w-0 flex-1 items-center gap-3">
            <span className="size-[30px] shrink-0 rounded-full bg-surface-2" />
            <span className="h-3 w-1/4 rounded bg-surface-2" />
          </span>
        </div>
      ))}
    </div>
  )
}
