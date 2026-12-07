import { ArrowPathIcon, ExclamationCircleIcon, MagnifyingGlassIcon, PlusIcon, VideoCameraIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

interface CamerasEmptyProps {
  canCreate: boolean
  onCreate: () => void
}

/** Todavía no hay ninguna cámara: con botón para agregar la primera. */
export function CamerasEmpty({ canCreate, onCreate }: CamerasEmptyProps) {
  return (
    <StateBox
      icon={VideoCameraIcon}
      title="Aún no hay cámaras"
      description="Agrega la primera con la dirección de video que entrega el grabador."
      action={
        canCreate ? (
          <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onCreate}>
            <PlusIcon aria-hidden="true" className="size-[18px]" />
            Agregar cámara
          </Button>
        ) : null
      }
    />
  )
}

/** La búsqueda no encontró nada. */
export function CamerasNoResults({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title={`Ninguna cámara coincide con "${query.trim()}"`}
      description="Busca por nombre o por lugar."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          Limpiar búsqueda
        </button>
      }
    />
  )
}

/** Error al cargar: no se confunde con "no hay cámaras". */
export function CamerasLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar las cámaras"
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

/** Un enlace a una cámara que no existe. */
export function CameraNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={VideoCameraIcon}
      title="No encontramos esa cámara"
      description="Puede que la hayan eliminado."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todas
        </button>
      }
    />
  )
}

/** Filas con la forma de las reales. La carga es un pulso suave de opacidad. */
export function CamerasSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">Cargando cámaras</span>
      {[0, 1, 2, 3, 4, 5].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-4 px-3 py-4 motion-safe:animate-pulse">
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="h-4 w-2/5 rounded bg-surface-2" />
            <span className="h-3 w-1/4 rounded bg-surface-2" />
          </span>
          <span className="hidden h-4 w-1/4 rounded bg-surface-2 sm:block" />
          <span className="h-4 w-20 rounded bg-surface-2" />
        </div>
      ))}
    </div>
  )
}
