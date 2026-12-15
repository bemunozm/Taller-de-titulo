import { ArrowPathIcon, CheckIcon, ClockIcon, DocumentTextIcon, ExclamationCircleIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { StateBox } from '@/components/traceability/TracePageStates'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'

/** Siluetas de la línea de tiempo mientras llega la lista. */
export function RecordsSkeleton({ label = 'Cargando registros' }: { label?: string }) {
  return (
    <div role="status" aria-busy="true" className="rounded-[22px] border border-hairline bg-surface p-2 shadow-card">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className="px-4 pt-4 pb-2">
        <div className="h-4 w-44 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
      </div>
      {[0, 1, 2, 3, 4].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-4 px-3 py-3">
          <div className="h-4 w-10 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          <div className="size-10 shrink-0 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" />
          <div className="flex flex-1 flex-col gap-2">
            <div className="h-4 w-3/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
            <div className="h-3 w-2/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          </div>
          <div className="hidden h-6 w-20 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none @2xl:block" />
        </div>
      ))}
    </div>
  )
}

/** Error al cargar la lista: no se confunde con "no hay registros". */
export function RecordsLoadError({ message, onRetry }: { message?: string; onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar los registros"
      description={message || 'Inténtalo de nuevo en un momento.'}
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

/** Hay registros, pero ninguno coincide con los filtros o la búsqueda. */
export function RecordsNoResults({ onClear }: { onClear: () => void }) {
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title="Ningún registro coincide"
      description="Con estos filtros no hay resultados."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          Limpiar filtros
        </button>
      }
    />
  )
}

/** Sin actividad en el período (y sin filtros que lo expliquen). */
export function RecordsEmptyPeriod({ title, description, onWiden }: { title: string; description: string; onWiden?: () => void }) {
  return (
    <StateBox
      icon={ClockIcon}
      title={title}
      description={description}
      action={
        onWiden ? (
          <button type="button" className={SECONDARY_BUTTON} onClick={onWiden}>
            Ver los últimos 30 días
          </button>
        ) : undefined
      }
    />
  )
}

/** Un período sin nada que reportar y eso es una buena noticia (Registros técnicos sin errores). */
export function RecordsAllGood({ title, description }: { title: string; description: string }) {
  return <StateBox icon={CheckIcon} iconClassName="text-success" title={title} description={description} />
}

/** Panel de PC sin registro elegido. */
export function RecordsPanelPlaceholder() {
  return (
    <div className="flex min-h-[220px] flex-col items-center justify-center gap-2 rounded-[18px] border border-dashed border-border p-6 text-center">
      <DocumentTextIcon aria-hidden="true" className="size-7 text-fg-muted" />
      <p className="text-sm text-fg-muted">Elige un registro para ver su detalle.</p>
    </div>
  )
}

/** El registro del enlace no existe o no es de tu condominio. */
export function RecordNotFound({ onClose, message }: { onClose: () => void; message?: string }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-warning"
      title="No encontramos este registro"
      description={message || 'Puede que ya no exista o que no sea de tu condominio.'}
      role="alert"
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
          Volver a la lista
        </button>
      }
    />
  )
}
