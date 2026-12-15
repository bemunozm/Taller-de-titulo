import clsx from 'clsx'
import { alertRiskLabel, alertStatusLabel } from '@/helpers/alertLabels'
import { getAttemptStatusMeta } from '@/helpers/gateSafety'
import type { TraceTone } from '@/helpers/traceTone'
import type { AnomalyStatus } from '@/types/anomaly'

const TONE_CLASSES: Record<TraceTone, string> = {
  success: 'bg-success/14 text-success',
  danger: 'bg-danger/13 text-danger',
  warning: 'bg-warning/16 text-warning',
  accent: 'bg-accent/13 text-accent',
  muted: 'bg-surface-2 text-fg-muted',
}

interface TraceTagProps {
  label: string
  tone: TraceTone
  className?: string
}

/** Etiqueta con punto de color: el texto dice lo mismo que el color, nunca depende solo de él. */
export function TraceTag({ label, tone, className }: TraceTagProps) {
  return (
    <span
      className={clsx(
        'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap',
        TONE_CLASSES[tone],
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {label}
    </span>
  )
}

/** Resultado de un paso de vehículo (Permitido, Denegado, Por aprobar...). */
export function DecisionTag({ decision, reason, className }: { decision: string; reason?: string | null; className?: string }) {
  const meta = getAttemptStatusMeta(decision, reason)
  return <TraceTag label={meta.label} tone={meta.tone} className={className} />
}

export function AlertStatusTag({ status, className }: { status: AnomalyStatus; className?: string }) {
  const meta = alertStatusLabel(status)
  return <TraceTag label={meta.label} tone={meta.tone} className={className} />
}

export function AlertRiskTag({
  suspicionLevel,
  aiStatus,
  className,
}: {
  suspicionLevel: string | null | undefined
  aiStatus: string | null | undefined
  className?: string
}) {
  const meta = alertRiskLabel(suspicionLevel, aiStatus)
  return <TraceTag label={meta.label} tone={meta.tone} className={className} />
}
