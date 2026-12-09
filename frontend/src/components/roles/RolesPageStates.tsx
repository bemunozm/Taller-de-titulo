import { ArrowPathIcon, ExclamationCircleIcon, MagnifyingGlassIcon, ShieldCheckIcon, TrashIcon } from '@heroicons/react/24/outline'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import type { RoleTypeFilter } from '@/types/roles'

/** Error al cargar: no se confunde con "no hay roles". */
export function RolesLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar los roles"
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

const EMPTY_TYPE_TITLES: Partial<Record<RoleTypeFilter, string>> = {
  system: 'No hay roles de sistema',
  custom: 'Aún no hay roles personalizados',
  deleted: 'No hay roles eliminados',
}

const EMPTY_TYPE_DESCRIPTIONS: Partial<Record<RoleTypeFilter, string>> = {
  custom: 'Crea uno partiendo de un rol de sistema.',
  deleted: 'Los roles que elimines quedan aquí y se pueden restaurar.',
}

interface RolesNoResultsProps {
  /** Texto buscado; vacío si lo que no da resultados es solo el filtro. */
  query: string
  type: RoleTypeFilter
  onClear: () => void
}

/** La búsqueda o el filtro no encontraron nada: nunca una lista vacía sin explicación. */
export function RolesNoResults({ query, type, onClear }: RolesNoResultsProps) {
  const text = query.trim()
  if (text) {
    return (
      <StateBox
        icon={MagnifyingGlassIcon}
        title={`Ningún rol coincide con "${text}"`}
        description="Prueba con otra palabra o mira todos los roles."
        action={
          <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
            Limpiar
          </button>
        }
      />
    )
  }
  return (
    <StateBox
      icon={type === 'deleted' ? TrashIcon : ShieldCheckIcon}
      title={EMPTY_TYPE_TITLES[type] ?? 'No hay roles en esta vista'}
      description={EMPTY_TYPE_DESCRIPTIONS[type] ?? 'Prueba con otro tipo de rol.'}
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          Ver todos
        </button>
      }
    />
  )
}

/** Un enlace a un rol que no existe, que ya se eliminó o que no se puede ver. */
export function RoleNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={ShieldCheckIcon}
      title="No encontramos ese rol"
      description="Puede que ya no exista o que lo hayan eliminado."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todos
        </button>
      }
    />
  )
}

/** Filas con la forma de las reales. La carga es un pulso suave de opacidad, sin brillo que corre. */
export function RolesSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">Cargando roles</span>
      {[0, 1, 2, 3, 4].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-4 px-3.5 py-4 motion-safe:animate-pulse">
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="h-4 w-2/5 rounded bg-surface-2" />
            <span className="h-3 w-4/5 rounded bg-surface-2" />
          </span>
          <span className="h-6 w-24 shrink-0 rounded-full bg-surface-2 max-sm:hidden" />
          <span className="h-3 w-16 shrink-0 rounded bg-surface-2 max-sm:hidden" />
          <span className="h-3 w-24 shrink-0 rounded bg-surface-2" />
        </div>
      ))}
    </div>
  )
}

/** El panel mientras llegan los roles: una cabecera apagada y filas de permisos. */
export function RolePanelSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex flex-col overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card motion-safe:animate-pulse"
    >
      <span className="sr-only">Cargando el rol</span>
      <div aria-hidden="true" className="flex flex-col gap-3 bg-surface-2 p-5">
        <span className="h-6 w-24 rounded-full bg-surface" />
        <span className="h-6 w-2/5 rounded bg-surface" />
        <span className="h-3 w-3/5 rounded bg-surface" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-3.5 p-5">
        {[0, 1, 2, 3].map((slot) => (
          <span key={slot} className="flex items-center justify-between gap-6">
            <span className="h-3.5 w-1/2 rounded bg-surface-2" />
            <span className="h-3.5 w-12 rounded bg-surface-2" />
          </span>
        ))}
      </div>
    </div>
  )
}
