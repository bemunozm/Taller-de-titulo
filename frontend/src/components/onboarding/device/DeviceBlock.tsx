import { useId, type ComponentType, type ReactNode, type SVGProps } from 'react'
import { StatusChip, type StatusChipTone } from '@/components/onboarding/StatusChip'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** `done`: listo. `pending`: falta algo de la persona. `unavailable`: este equipo no puede (no es un pendiente). `checking`: se averigua. */
export type DeviceBlockStatus = 'done' | 'pending' | 'unavailable' | 'checking'

const STATUS: Record<DeviceBlockStatus, { label: string; tone: StatusChipTone }> = {
  done: { label: 'Listo', tone: 'success' },
  pending: { label: 'Pendiente', tone: 'warning' },
  unavailable: { label: 'No disponible', tone: 'muted' },
  checking: { label: 'Revisando…', tone: 'muted' },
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
 * Una fila del paso "Instalar y avisos": qué es, para qué sirve, cómo está ahora y qué se puede hacer. El
 * estado se anuncia con `aria-live` cuando cambia (al instalar, al activar, al conceder el permiso). Las filas
 * se agrupan en una tarjeta (`DeviceStep`).
 */
export function DeviceBlock({ icon: BlockIcon, title, status, description, children }: DeviceBlockProps) {
  const titleId = useId()
  const { label, tone } = STATUS[status]

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-muted">
          <BlockIcon className="size-5" />
        </span>
        <h2 id={titleId} className="min-w-0 flex-1 text-[15px] font-semibold text-fg">
          {title}
        </h2>
        <StatusChip tone={tone} live>
          {label}
        </StatusChip>
      </div>
      <p className="text-[13px] leading-snug text-fg-muted">{description}</p>
      {children ? <div className="flex flex-col gap-3">{children}</div> : null}
    </section>
  )
}
