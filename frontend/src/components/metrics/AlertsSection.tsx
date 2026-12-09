import { ChevronRightIcon } from '@heroicons/react/20/solid'
import { Link } from 'react-router-dom'
import { formatCount } from '@/helpers/metricsFormat'
import type { AlertsMetrics, MetricsSection } from '@/types/metrics'
import { SectionEmpty, SectionError, SectionFrame } from './SectionFrame'

interface AlertsSectionProps {
  section: MetricsSection<AlertsMetrics>
  /** Pestaña de alertas de Trazabilidad con el mismo período. */
  alertsHref: string
  onRetry: () => void
}

const TITLE = 'Alertas del Guardián'

/** Alertas del período: total, cuántas se revisaron y cuántas siguen abiertas. */
export function AlertsSection({ section, alertsHref, onRetry }: AlertsSectionProps) {
  if (!section.ok) {
    return (
      <SectionFrame id="alerts" title={TITLE}>
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const data = section.data
  if (data.total === 0) {
    return (
      <SectionFrame id="alerts" title={TITLE}>
        <SectionEmpty>Sin alertas en este período.</SectionEmpty>
      </SectionFrame>
    )
  }

  return (
    <SectionFrame
      id="alerts"
      title={TITLE}
      aside={
        <Link
          to={alertsHref}
          className="-my-2 inline-flex min-h-11 items-center gap-0.5 rounded-md text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Ver alertas
          <ChevronRightIcon aria-hidden="true" className="size-4" />
        </Link>
      }
    >
      <p className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <span className="flex items-baseline gap-1.5">
          <span className="text-[32px] leading-none font-semibold tracking-[-0.02em] text-fg tabular-nums">
            {formatCount(data.total)}
          </span>
          <span className="text-sm text-fg-muted">{data.total === 1 ? 'alerta' : 'alertas'}</span>
        </span>
        <span className="text-sm font-medium text-success tabular-nums">
          {formatCount(data.reviewed)} {data.reviewed === 1 ? 'revisada' : 'revisadas'}
        </span>
        <span className="text-sm font-medium text-warning tabular-nums">
          {formatCount(data.open)} {data.open === 1 ? 'abierta' : 'abiertas'}
        </span>
      </p>
    </SectionFrame>
  )
}
