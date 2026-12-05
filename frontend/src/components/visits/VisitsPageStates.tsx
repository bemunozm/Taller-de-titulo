import { ArrowPathIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import { SECONDARY_BUTTON } from './visitButtonStyles'

interface StateBoxProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  iconClassName?: string
  title: string
  description: string
  action?: ReactNode
  role?: 'alert'
}

export function StateBox({ icon: Icon, iconClassName = 'text-fg-muted', title, description, action, role }: StateBoxProps) {
  return (
    <div
      role={role}
      className="flex min-h-[220px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-border p-6 text-center"
    >
      <Icon aria-hidden="true" className={`size-8 ${iconClassName}`} />
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      <p className="text-sm text-fg-muted">{description}</p>
      {action}
    </div>
  )
}

export function PassSkeletons() {
  return (
    <div role="status" aria-busy="true" className="grid grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-5">
      <span className="sr-only">Cargando visitas</span>
      {[0, 1, 2].map((slot) => (
        <div key={slot} aria-hidden="true" className="h-[210px] animate-pulse rounded-[22px] bg-surface-2 motion-reduce:animate-none" />
      ))}
    </div>
  )
}

interface VisitsLoadErrorProps {
  onRetry: () => void
}

/** Error al cargar las visitas: no se confunde con "no hay visitas". */
export function VisitsLoadError({ onRetry }: VisitsLoadErrorProps) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title="No pudimos cargar las visitas"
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
