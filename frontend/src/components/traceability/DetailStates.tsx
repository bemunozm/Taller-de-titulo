import { ArrowPathIcon, ExclamationCircleIcon, NoSymbolIcon } from '@heroicons/react/24/outline'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { SECONDARY_BUTTON } from './traceButtons'
import { DetailShell } from './DetailShell'

interface DetailLoadingProps {
  label: string
  onClose: () => void
}

/** El detalle mientras llega: siluetas con el mismo tamaño que el contenido real. */
export function DetailLoading({ label, onClose }: DetailLoadingProps) {
  return (
    <DetailShell label={label} onClose={onClose}>
      <div role="status" aria-busy="true" className="flex flex-col gap-4">
        <span className="sr-only">Cargando el detalle</span>
        <div aria-hidden="true" className="aspect-[5/3] w-full animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
        <div aria-hidden="true" className="h-8 w-2/3 animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />
        <div aria-hidden="true" className="h-16 w-full animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />
        <div aria-hidden="true" className="h-24 w-full animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />
      </div>
    </DetailShell>
  )
}

interface DetailFailureProps {
  label: string
  error: unknown
  onRetry: () => void
  onClose: () => void
}

/** Error del detalle: un 404 o un 403 no se arreglan reintentando, una falla de red sí. */
export function DetailFailure({ label, error, onRetry, onClose }: DetailFailureProps) {
  const status = getApiErrorStatus(error)
  const missing = status === 404
  const forbidden = status === 401 || status === 403
  const title = missing ? 'No encontramos este registro' : forbidden ? 'No tienes acceso a este registro' : 'No pudimos cargar el registro'
  const description = missing
    ? 'Puede que ya se haya borrado o que no sea de tu condominio.'
    : forbidden
      ? 'Pídele acceso a la administración.'
      : 'Revisa tu conexión e inténtalo de nuevo.'

  return (
    <DetailShell label={label} onClose={onClose}>
      <div role="alert" className="flex flex-col items-center gap-2.5 py-8 text-center">
        {missing || forbidden ? (
          <NoSymbolIcon aria-hidden="true" className="size-8 text-fg-muted" />
        ) : (
          <ExclamationCircleIcon aria-hidden="true" className="size-8 text-danger" />
        )}
        <h2 className="text-base font-semibold text-fg">{title}</h2>
        <p className="text-sm text-fg-muted">{description}</p>
        {missing || forbidden ? (
          <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
            Volver a la lista
          </button>
        ) : (
          <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
            <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
            Reintentar
          </button>
        )}
      </div>
    </DetailShell>
  )
}
