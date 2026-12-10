import { CheckCircleIcon, ClockIcon, MinusCircleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useId, type ComponentType, type ReactNode, type SVGProps } from 'react'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** `done`: listo. `pending`: falta algo de la persona. `unavailable`: este equipo no puede (no es un pendiente). `checking`: se averigua. */
export type DeviceBlockStatus = 'done' | 'pending' | 'unavailable' | 'checking'

const STATUS: Record<DeviceBlockStatus, { label: string; icon: Icon; className: string }> = {
  done: { label: 'Listo', icon: CheckCircleIcon, className: 'bg-success/12 text-success' },
  pending: { label: 'Pendiente', icon: ClockIcon, className: 'bg-warning/15 text-warning' },
  unavailable: { label: 'No disponible', icon: MinusCircleIcon, className: 'bg-surface-2 text-fg-muted' },
  checking: { label: 'Revisando…', icon: ClockIcon, className: 'bg-surface-2 text-fg-muted' },
}

interface DeviceBlockProps {
  icon: Icon
  title: string
  status: DeviceBlockStatus
  /** Una frase que explica para qué sirve. */
  description: string
  children?: ReactNode
}

/**
 * Un bloque del paso "Instalar y avisos": qué es, para qué sirve, cómo está ahora y qué se puede hacer. El
 * estado se anuncia con `aria-live` cuando cambia (al instalar, al activar, al conceder el permiso).
 */
export function DeviceBlock({ icon: BlockIcon, title, status, description, children }: DeviceBlockProps) {
  const titleId = useId()
  const { label, icon: StatusIcon, className } = STATUS[status]

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
          <BlockIcon className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 id={titleId} className="text-[15px] font-semibold text-fg">
              {title}
            </h2>
            <span
              aria-live="polite"
              className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap', className)}
            >
              <StatusIcon aria-hidden="true" className="size-3.5" />
              {label}
            </span>
          </div>
          <p className="text-[13px] leading-snug text-fg-muted">{description}</p>
        </div>
      </div>
      {children ? <div className="flex flex-col gap-3">{children}</div> : null}
    </section>
  )
}
