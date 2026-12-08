import { ArrowPathIcon, ExclamationCircleIcon, MagnifyingGlassIcon, PlusIcon, UserIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

/** Todavía no hay ninguna cuenta. */
export function UsersEmpty({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <StateBox
      icon={UserIcon}
      title="Aún no hay usuarios"
      description="Crea la cuenta de la primera persona."
      action={
        canCreate ? (
          <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onCreate}>
            <PlusIcon aria-hidden="true" className="size-[18px]" />
            Nuevo usuario
          </Button>
        ) : null
      }
    />
  )
}

interface UsersNoResultsProps {
  /** Texto buscado; vacío si lo que no da resultados es solo un filtro. */
  query: string
  onClear: () => void
}

/** La búsqueda o el filtro no encontraron nada: nunca una lista vacía sin explicación. */
export function UsersNoResults({ query, onClear }: UsersNoResultsProps) {
  const text = query.trim()
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title={text ? `Nadie coincide con "${text}"` : 'Nadie en esta vista'}
      description={text ? 'Busca por nombre, correo o RUT.' : 'Prueba con otro estado o con otro rol.'}
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          {text ? 'Limpiar' : 'Ver todos'}
        </button>
      }
    />
  )
}

/** Error al cargar: no se confunde con "no hay usuarios". */
export function UsersLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar los usuarios"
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

/** Un enlace a una cuenta que no existe o que no está a la vista de quien mira. */
export function UserNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={UserIcon}
      title="No encontramos esa cuenta"
      description="Puede que no exista o que no sea de tu condominio."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todos
        </button>
      }
    />
  )
}

/** Filas con la forma de las reales. La carga es un pulso suave de opacidad, sin brillo que corre. */
export function UsersSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">Cargando usuarios</span>
      {[0, 1, 2, 3, 4, 5].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-3 px-3 py-3.5 motion-safe:animate-pulse">
          <span className="size-10 shrink-0 rounded-full bg-surface-2" />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="h-4 w-2/5 rounded bg-surface-2" />
            <span className="h-3 w-3/5 rounded bg-surface-2" />
          </span>
        </div>
      ))}
    </div>
  )
}
