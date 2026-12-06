import { ClockIcon, LockOpenIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { GateLabel } from '@/helpers/vehicleGate'
import { TraceTag } from '@/components/traceability/TraceTag'

interface GateTagProps {
  gate: GateLabel
  className?: string
}

const QUIET = 'inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap text-fg-muted'

/**
 * Qué hace el portón con la patente. Lo normal ("Abre solo", "Sin visita vigente")
 * va en gris y sin fondo; solo lo que portería debe distinguir de un vistazo lleva color.
 * El texto dice lo mismo que el color: nunca depende solo de él.
 */
export function GateTag({ gate, className }: GateTagProps) {
  switch (gate.kind) {
    case 'opens':
      return (
        <span className={clsx(QUIET, className)}>
          <LockOpenIcon aria-hidden="true" className="size-4 shrink-0" />
          {gate.label}
        </span>
      )
    case 'visit-none':
      return (
        <span className={clsx(QUIET, className)}>
          <ClockIcon aria-hidden="true" className="size-4 shrink-0" />
          {gate.label}
        </span>
      )
    case 'visit':
      return <TraceTag label={gate.label} tone="accent" className={className} />
    case 'visit-today':
      return <TraceTag label={gate.label} tone="success" className={className} />
    case 'desk':
      return <TraceTag label={gate.label} tone="warning" className={className} />
    case 'inactive':
      return <TraceTag label={gate.label} tone="muted" className={className} />
  }
}
